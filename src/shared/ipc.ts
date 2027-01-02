// The only contract between the main process and the renderer: channel names, payload types and the validators the
// main process applies to every payload. The renderer is untrusted input: a handler never sees a value that did not
// pass through the matching `parse*` function here. This module must stay free of Node and DOM APIs (it is bundled
// into the preload script and the renderer too).
import type { MarketplaceApplyView, MarketplaceSearchInput, MarketplaceSearchView, MarketplaceSelection, MarketplaceTarget } from "./marketplace.ts"
import type {
  AgentSkillsOutcome, McpAddInput, McpAddOutcome, McpListOutcome, McpMountResult,
  McpRotateCredentialsOutcome, McpTestOutcome, McpUpdateInput, McpUpdateOutcome,
  SkillInspectOutcome, SkillInstallInput, SkillInstallOutcome, SkillInstallTarget,
  SkillPickLocalOutcome, SkillSourceHostsOutcome,
} from "./extensions.ts"
import { readDutyAction, type DutyRequest, type DutyResult } from "./dingtalk-duties.ts"
import { ROBOT_CHAT_ID, type RobotChatDetailView, type RobotView } from "./dingtalk-robots.ts"
import { checkAcpCommand, isAcpPresetId, type AcpPresetId } from "./acp.ts"
import { checkAccelerator } from "./accelerator.ts"
import {
  QCA_SETTINGS_EFFORT_ID, QCA_SETTINGS_MCP_ID, QCA_SETTINGS_MODEL_ID,
  QCA_SETTINGS_SKILL_ID, QCA_SETTINGS_SKILL_VERSION, validQcaSecretName,
  type AgentSettingsSection, type QcaConnectionAdd, type QcaConnectionHelpInput,
  type QcaConnectionTarget, type QcaIdentityConnectionTarget,
  type AgentModelOption, type AgentSessionModelOverride, type AgentSettingsMutation, type AgentSettingsView,
} from "./agent-settings.ts"
import { ATTACHMENT_HANDLE, ATTACH_LIMITS, ATTACH_SCOPE, FILE_BOUNDS, FILE_RETENTIONS, type GroupFilesPatch, type StageResultView, type StagedView, type UploadProgressView } from "./attachments.ts"
import { isAgentIcon } from "./agent-icons.ts"
import type { A2aShareFrame, AgentExchangeView, PeerConnectionsView, ProxySettings } from "./model.ts"
import { MEMORY_ID, type GroupMemoryPolicy, type PromoteSetting, type OnLeaveSetting, type DreamDecisionInput, GROUP_MEMORY_POLICIES, PROMOTE_SETTINGS, ON_LEAVE_SETTINGS, type DreamDecisionView, type DreamReportView, type ForgetView, type GroupMemoryOverview } from "./group-memory.ts"
import { PERSONAL_MEMORY_LIMITS, PERSONAL_MEMORY_SCOPES, PERSONAL_MEMORY_USES, type PersonalMemoryDreamView, type PersonalMemoryListView, type PersonalMemoryMutationView, type PersonalMemoryScopeChoice, type PersonalMemoryUse } from "./personal-memory.ts"
import { GROUP_EVENT_ID, GROUP_ID, GROUP_LIMITS, type GroupLinksView, GROUP_ROUTING_POLICIES, WAIT_SECONDS, type GroupWaitingView, type QcaGroupTargetView, type GroupDetailView, type GroupHistoryView, type GroupPostView, type GroupReadView, type GroupRoutingView, type GroupStopView, type GroupStreamView, type GroupSummaryView } from "./groups.ts"
import { CONTROL_LIMITS, INVITATION_CODE, INVITATION_ID, INVITE_DAYS, INVITE_HANDLE, PERSON_HANDLE, type AgentControlsState, type AgentControlsView, type GroupDraftView, type GroupPersonView, type InvitationsView, type InviteOutcome, type JoinPreviewOutcome, type JoinResult, type PersonRole } from "./group-people.ts"
import {
  BAD_FRIEND_ADDRESS, CONTACT_CODE, CONTACT_DAILY_RUNS_MAX, CONTACT_DAYS, CONTACT_GROUP_INVITE_ID, CONTACT_HANDLE, CONTACT_ID, CONTACT_INVITE_ID, CONTACT_MAX_GRANTED_AGENTS, CONTACT_NOTE_MAX,
  type ContactCardOutcome, type ContactCardsView, type ContactChatOutcome, type ContactGrantsInput, type ContactGrantsView, type ContactGroupInviteAcceptOutcome, type ContactGroupInviteRowView, type ContactGroupInvitesView, type ContactPeerAgentView, type ContactPeerAskOutcome, type ContactPreviewOutcome, type ContactsView,
} from "./contacts.ts"
import {
  TEAM_DAILY_RUNS_MAX, TEAM_DESCRIPTION_MAX, TEAM_HANDLE, TEAM_ID, TEAM_NAME_MAX,
  type TeamCodeCopied, type TeamCodeInfo, type TeamReadOutcome, type TeamsView,
} from "./teams.ts"
import { FRIEND_ADDRESS_MAX, FRIEND_NAME_MAX, FRIEND_NOTE_MAX, FRIEND_REQUEST_ID, type FriendAsked, type FriendsView } from "./friends.ts"
import { checkAgentUrl } from "./agent-url.ts"
import { isPlazaRoaming, PZONE_HANDLE, type PlazaCommand, type PlazaView } from "./pzone.ts"
import { A2A_GRANT_LIMITS, isA2aCaller, type A2aGrantInputView, type A2aGrantSaveOutcome, type A2aGrantsOutcome } from "./a2a-grants.ts"
import { VOICE_ID, VOICE_ITEM_ID, VOICE_LIMITS, VOICE_PCM, VOICE_PROTOCOLS, type VoiceDefault, type VoiceEvent, type VoiceProviderInput, type VoiceRefreshResult, type VoiceSaveOutcome, type VoiceSettingsView, type VoiceStarted } from "./voice.ts"
import { checkA2aHost, checkA2aPort, checkP2pRelayCertPin, checkP2pRelayUrl, checkProxySettings } from "./network-settings.ts"
import { isTheme, THEMES, type Theme } from "./theme.ts"
import { BUNDLE_KNOWLEDGE_MODES, BUNDLE_MEMORY_MODES } from "../../vendor/voxloom-agent-client/src/constants.ts"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/errors.ts"
import type { AgentBackend, AgentInfo, ConversationHistory, EventsOptions, LoggedRunEvent, Meta, RunContextItem, RunView, StartRunInput } from "../../vendor/voxloom-agent-client/src/types.ts"
import type { PmChatInput, PmChatSnapshot } from "../qca-ui/pm-chat-model.ts"
import type { A2aBot, AgentImportOutcome } from "../qca-ui/a2a-model.ts"
import { sanitizeA2aBotHistory, type A2aBotHistorySnapshot, type A2aHistoryMap } from "../qca-ui/a2a-history.ts"
import { CHANGE_STATES, CONTEXT_WINDOW_MAX_TOKENS, CONTEXT_WINDOW_MIN_TOKENS, THINKING_EFFORT_LEVELS } from "./model.ts"
import { ACCOUNT_SERVER_HINT, ACCOUNT_USERNAME, parseAccountServer } from "./account-server.ts"
import { parseRemoteHost, REMOTE_HOST_HINT } from "./remote-host.ts"

import type { A2aImportConfirmOutcome, A2aImportPreviewOutcome, A2aImportSourcePayload, A2aInboundModeView, A2aInboundPolicyOutcome, A2aInboundPolicyPatchView, A2aInboundPolicyView, A2aInboxExchangeView, A2aInboxListOutcome, A2aInvitePatchView, A2aInvitesOutcome, A2aInviteView, A2aMigrateOutcome, A2aPublishOutcome, A2aShareSaveOutcome, AgentEffortOutcome, AgentModelOutcome, AgentView, SignInCodeState, SignInCodeView, AccountHostView, AppStatus, ApprovalDecision, BotTestResult, BotView, BundleConfirmOutcome, BundleExportOutcome, BundleKnowledgeChoice, BundleMemoryChoice, BundlePreviewOutcome, ChangeActionOutcome, ChangeStateName, ChangeView, ConversationView, DefaultModelOutcome, ImagegenAdapterKind, ImagegenKeyOutcome, ImagegenProvidersListOutcome, ImagegenQuality, ImeAssetView, IpcError, LocalModelChoice , McpOAuthStartOutcome, McpOAuthStatusOutcome, ModelAddedView, ModelAddOutcome, ModelAddValues, ModelListOutcome, ModelSpecOutcome, NewAgentOutcome, OnboardingState, OpenTarget, ProviderDiscoveryOutcome, ProviderRotateKeyOutcome, ProvidersListOutcome, QuickPrefs, ReleaseUpdateView, Result, RunActivityView, RunMetricsView, RunStartView, RunViewModel, SchedulesListOutcome, SecureChooseFileOutcome, SecureEndedView, SecureOpenOutcome, SecureRequestView, SecureSubmitOutcome, SettingsView, SkillsListOutcome, StandingListOutcome, TurnView, TwinDraftsListOutcome, TwinDraftStatusView, TwinDraftViewModel, UpgradeBackupsView, WatchesListOutcome, WatchViewModel } from "./model.ts"

import type { QcaEnvironmentCreate, QcaEnvironmentView } from "./qca-environment.ts"
import type { QcaBot, QcaBotCreate, QcaCatalogView, QcaCredentialState, QcaHistory, QcaNotificationState, QcaSession } from "../qca-ui/model.ts"


export class IpcValidationError extends Error {
  readonly code = "invalid_request"
  constructor(message: string) { super(message); this.name = "IpcValidationError" }
}

/** Limits follow the Agent API contract (limits.input 64000, limits.reply 4000, conversation id pattern). */
export const LIMITS = { input: 64_000, reply: 4_000, id: 128, url: 2_048, botName: 80, key: 4_096, path: 4_096, quickEntries: 200 } as const
/** The built-in input method's assets. The page names one of these and nothing else; the main process maps it to a file. */
export const IME_ASSET_NAMES = ["pinyin-dict", "pinyin-index", "wubi86-index"] as const
export type ImeAssetName = (typeof IME_ASSET_NAMES)[number]
/** Per-item limit of a run context item (the Agent API's); a larger clipboard is refused, never cut. */
export const CONTEXT_ITEM_LIMIT = 32_000
/** An Agent reference as the backends spell it (`owner/agent`, `host:port/agent`): printable, no spaces. */
export const AGENT_REF = /^[^\s\u0000-\u001f\u007f]{1,256}$/u
export interface QcaCatalog {
  templates: { id: string; name: string; description?: string }[]
  identities: { id: string; name: string }[]
  environments: { id: string; name: string }[]
}
export type QcaRegion = "global" | "cn"
export type QcaRegionInput = { region?: QcaRegion }
function qcaRegion(region: unknown): QcaRegionInput {
  if (region === undefined) return {}
  if (region === "global" || region === "cn") return { region }
  throw new IpcValidationError("Choose the global or China Qoder region.")
}
export type QcaSetup = QcaRegionInput & { identity: string } & (
  { template: string; managedQca?: true } | { name: string; environment: string; submission: string; purpose?: string; example?: string; managedQca?: true }
)
export const CONVERSATION_ID = /^[A-Za-z0-9._-]{1,64}$/u
/** Bot, agent, run and approval ids: opaque server or registry strings, restricted to a safe alphabet. */
/** An import handle: 128 random bits as hex, minted by the main process. */
export const BUNDLE_HANDLE = /^[0-9a-f]{32}$/u
/** The plan digest the server wants echoed (sha256 hex). */
export const BUNDLE_CONFIRM = /^[0-9a-f]{64}$/u
/** A library skill's name as the page sends it back: one printable token, as the server lists it. */
export const SKILL_NAME = /^[^\s\u0000-\u001f\u007f]{1,128}$/u
/** A new-Agent submission id: minted by the page per dialog submission, only ever turned into an idempotency key by the main process. */
export const SUBMISSION_ID = /^[A-Za-z0-9-]{8,64}$/u
export const MAX_SKILLS = 100
export const OPAQUE_ID = /^[A-Za-z0-9._:@-]{1,128}$/u
export const MCP_SERVER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u
/** The digest a Change decision quotes: opaque to the page, which passes back exactly what the server gave it. */
export const CHANGE_DIGEST = /^[A-Za-z0-9._:+/=-]{1,256}$/u
/** A secure-input request id: 128 random bits as hex, minted by the main process for one Change. */
export const SECURE_REQUEST_ID = /^[0-9a-f]{32}$/u
/** An owner field's name as the server declares it (`apiKey`), and the most that one secret value may hold (Agent API: 1-8192 characters). */
export const FIELD_NAME = /^(?:[A-Za-z][A-Za-z0-9_]{0,63}|env:[A-Za-z_][A-Za-z0-9_]{0,63}|file:[A-Za-z0-9._-]{1,64}|header:[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64})$/u
const FORBIDDEN_FIELD_NAMES = new Set(["__proto__", "constructor", "prototype"])
export const isSafeFieldName = (name: string): boolean => FIELD_NAME.test(name) && !FORBIDDEN_FIELD_NAMES.has(name)
export const SECRET_VALUE_MAX = 8_192
/** A field of kind `file` (`file:<name>`) holds the content of a credential file: UTF-8 text, at most this many BYTES (Agent API `fileValueMaxBytes`). */
export const FILE_VALUE_MAX_BYTES = 65_536
export const isFileFieldName = (name: string): boolean => name.startsWith("file:")
/** The bytes of a string as UTF-8 (the page has no Buffer). */
export const utf8Bytes = (value: string): number => new TextEncoder().encode(value).length
export const MAX_SECURE_FIELDS = 8
/** The Add a model dialog's argument names (the schema's property names) and its bounds. */
export const MODEL_ARG_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/u
export const MODEL_ARGS_MAX = 12
export const MODEL_TEXT_MAX = 2_000
export const MODEL_LIST_MAX = 32

/** The most the app icon is ever told about (a larger or negative report is clamped to 0..9999). */
export const UNREAD_MAX = 9999

// ---------------------------------------------------------------- channels

export const CHANNELS = {
  appStatus: "flybots:app.status",
  appPage: "flybots:app.page",
  pmLink: "flybots:pm-link",
  pmHub: "flybots:pm-hub",
  pmHubChat: "flybots:pm-hub.chat",
  unreadReport: "flybots:unread.report",
  fullscreenStatus: "flybots:window.fullscreenStatus",
  fullscreenExit: "flybots:window.fullscreenExit",
  botsList: "flybots:bots.list",
  agentsList: "flybots:agents.list",
  pzone: "flybots:pzone.agent",
  conversationsList: "flybots:conversations.list",
  conversationsRuns: "flybots:conversations.runs",
  runsStart: "flybots:runs.start",
  runsAttach: "flybots:runs.attach",
  runsGet: "flybots:runs.get",
  runsReply: "flybots:runs.reply",
  runsSteer: "flybots:runs.steer",
  runsApprove: "flybots:runs.approve",
  runsCancel: "flybots:runs.cancel",
  runsActivity: "flybots:runs.activity",
  runsMetrics: "flybots:runs.metrics",
  agentExchanges: "flybots:agents.exchanges",
  openExternal: "flybots:app.openExternal",
  sidecarRetry: "flybots:sidecar.retry",
  sidecarRestart: "flybots:sidecar.restart",
  botsAdd: "flybots:bots.add",
  qcaCatalog: "flybots:qca.catalog",
  qcaCredential: "flybots:qca.credential",
  qcaSetup: "flybots:qca.setup",
  botsRemove: "flybots:bots.remove",
  botsRevokeCollab: "flybots:bots.revokeCollab",
  serversAdd: "flybots:servers.add",
  serversSetHome: "flybots:servers.setHome",
  serversStopResident: "flybots:servers.stopResident",
  computersAccess: "flybots:computers.access",
  desktopToolsSet: "flybots:desktopTools.set",
  computersChoose: "flybots:computers.choose",
  computersForget: "flybots:computers.forget",
  accountSignIn: "flybots:account.signIn",
  accountCodeSignIn: "flybots:account.code.signIn",
  accountCode: "flybots:account.code",
  accountCodeState: "flybots:account.code.state",
  accountSignOut: "flybots:account.signOut",
  accountMergePlan: "flybots:account.merge.plan",
  accountMerge: "flybots:account.merge",
  accountBackup: "flybots:account.backup",
  accountBackupNow: "flybots:account.backup.now",
  accountBringBack: "flybots:account.backup.bringBack",
  backups: "flybots:backups",
  backupsRestore: "flybots:backups.restore",
  backupsDelete: "flybots:backups.delete",
  accountHost: "flybots:account.host",
  accountHostOpen: "flybots:account.host.open",
  accountHostClose: "flybots:account.host.close",
  accountHostPassword: "flybots:account.host.password",
  peersList: "flybots:peers.list",
  peersSetPair: "flybots:peers.setPair",
  peersSetQcaHost: "flybots:peers.setQcaHost",
  botsTest: "flybots:bots.test",
  a2aPublish: "flybots:a2a.publish",
  cardsDetectClipboard: "flybots:cards.detectClipboard",
  a2aShareRefresh: "flybots:a2a.shareRefresh",
  a2aShareCopy: "flybots:a2a.shareCopy",
  a2aShareSaveFile: "flybots:a2a.shareSaveFile",
  a2aShareCancel: "flybots:a2a.shareCancel",
  a2aImport: "flybots:a2a.import",
  a2aImportPreview: "flybots:a2a.importPreview",
  a2aImportConfirm: "flybots:a2a.importConfirm",
  a2aImportCancel: "flybots:a2a.importCancel",
  a2aRefreshAgent: "flybots:a2a.refreshAgent",
  a2aRemoveAgent: "flybots:a2a.removeAgent",
  a2aInvitesList: "flybots:a2a.invitesList",
  a2aInvitesUpdate: "flybots:a2a.invitesUpdate",
  a2aInvitesRevoke: "flybots:a2a.invitesRevoke",
  a2aInboxList: "flybots:a2a.inboxList",
  a2aInboxGet: "flybots:a2a.inboxGet",
  a2aInboundPolicyGet: "flybots:a2a.inboundPolicyGet",
  a2aInboundPolicySet: "flybots:a2a.inboundPolicySet",
  a2aMigrateLegacy: "flybots:a2a.migrateLegacy",
  a2aGrantsList: "flybots:a2a.grantsList",
  a2aGrantsSet: "flybots:a2a.grantsSet",
  settingsGet: "flybots:settings.get",
  checkForUpdates: "flybots:app.checkForUpdates",
  updatesStatus: "flybots:updates.status",
  updatesCheck: "flybots:updates.check",
  updatesDownload: "flybots:updates.download",
  updatesOpenPage: "flybots:updates.openPage",
  settingsUpdate: "flybots:settings.update",
  quickLoad: "flybots:quick.load",
  quickSave: "flybots:quick.save",
  quickClipboard: "flybots:quick.clipboard",
  quickHide: "flybots:quick.hide",
  quickResize: "flybots:quick.resize",
  quickOpen: "flybots:quick.open",
  quickShowMain: "flybots:quick.showMain",
  bundlesExport: "flybots:bundles.export",
  bundlesImportPreview: "flybots:bundles.importPreview",
  bundlesImportConfirm: "flybots:bundles.importConfirm",
  bundlesImportCancel: "flybots:bundles.importCancel",
  changesList: "flybots:changes.list",
  changesGet: "flybots:changes.get",
  changesDecide: "flybots:changes.decide",
  changesUndo: "flybots:changes.undo",
  standingList: "flybots:standing.list",
  standingRevoke: "flybots:standing.revoke",
  standingSetTtl: "flybots:standing.setTtl",
  agentsCreate: "flybots:agents.create",
  agentsDelete: "flybots:agents.delete",
  agentsAttachSkills: "flybots:agents.attachSkills",
  agentsSetIcon: "flybots:agents.setIcon",
  agentsSetModel: "flybots:agents.setModel",
  agentsSetEffort: "flybots:agents.setEffort",
  skillsList: "flybots:skills.list",
  skillsInspect: "flybots:skills.inspect",
  skillsAgentList: "flybots:skills.agentList",
  skillsInstall: "flybots:skills.install",
  skillsPickLocal: "flybots:skills.pickLocal",
  skillsUpdate: "flybots:skills.update",
  skillsRemove: "flybots:skills.remove",
  skillsDetach: "flybots:skills.detach",
  skillsRemoveFromAgent: "flybots:skills.removeFromAgent",
  skillsSourceHosts: "flybots:skills.sourceHosts",
  skillsSetSourceHosts: "flybots:skills.setSourceHosts",
  mcpList: "flybots:mcp.list",
  mcpTest: "flybots:mcp.test",
  mcpAdd: "flybots:mcp.add",
  mcpUpdate: "flybots:mcp.update",
  mcpRotateCredentials: "flybots:mcp.rotateCredentials",
  mcpRemove: "flybots:mcp.remove",
  mcpSetMounts: "flybots:mcp.setMounts",
  marketplaceSearch: "flybots:marketplace.search",
  marketplaceApply: "flybots:marketplace.apply",
  onboardingList: "flybots:onboarding.list",
  onboardingSet: "flybots:onboarding.set",
  modelsSpec: "flybots:models.spec",
  modelsDiscover: "flybots:models.discover",
  modelsDiscoverProvider: "flybots:models.discoverProvider",
  modelsUseLocal: "flybots:models.useLocal",
  modelsAdd: "flybots:models.add",
  modelsConnectTOne: "flybots:models.connectTOne",
  modelsList: "flybots:models.list",
  modelsSetDefault: "flybots:models.setDefault",
  providersList: "flybots:providers.list",
  providersDiscover: "flybots:providers.discover",
  providersUpdate: "flybots:providers.update",
  providersRotateKey: "flybots:providers.rotateKey",
  providersRemove: "flybots:providers.remove",
  imagegenList: "flybots:imagegen.list",
  imagegenAdd: "flybots:imagegen.add",
  imagegenUpdate: "flybots:imagegen.update",
  imagegenRotateKey: "flybots:imagegen.rotateKey",
  imagegenRemove: "flybots:imagegen.remove",
  imagegenSetDefault: "flybots:imagegen.setDefault",
  voiceList: "flybots:voice.list",
  voiceSave: "flybots:voice.save",
  voiceKey: "flybots:voice.key",
  voiceRemove: "flybots:voice.remove",
  voiceDefault: "flybots:voice.default",
  voiceRefreshModels: "flybots:voice.refresh_models",
  voiceStart: "flybots:voice.start",
  voiceAudio: "flybots:voice.audio",
  voicePlayed: "flybots:voice.played",
  voiceAnswer: "flybots:voice.answer",
  voiceStop: "flybots:voice.stop",
  schedulesList: "flybots:schedules.list",
  schedule: "flybots:schedules.manage",
  dingTalkDuties: "flybots:dingtalk.duties",
  dingTalkRobots: "flybots:dingtalk.robots",
  dingTalkRobotChat: "flybots:dingtalk.robotChat",
  dingTalkRobotChatClear: "flybots:dingtalk.robotChatClear",
  twinDraftsList: "flybots:twinDrafts.list",
  twinDraftsDecide: "flybots:twinDrafts.decide",
  watchesList: "flybots:watches.list",
  watchesCheck: "flybots:watches.check",
  watchesCancel: "flybots:watches.cancel",
  mcpOAuthStart: "flybots:mcp.oauthStart",
  mcpOAuthStatus: "flybots:mcp.oauthStatus",
  secureOpen: "flybots:secure.open",
  secureRequest: "flybots:secure.request",
  secureSubmit: "flybots:secure.submit",
  secureCancel: "flybots:secure.cancel",
  secureChooseFile: "flybots:secure.chooseFile",
  secureClearFile: "flybots:secure.clearFile",
  imeAsset: "flybots:ime.asset",

  groupsList: "flybots:groups.list",
  groupsGet: "flybots:groups.get",
  groupsCreate: "flybots:groups.create",
  groupsUpdate: "flybots:groups.update",
  groupsDelete: "flybots:groups.delete",
  groupsMembersAdd: "flybots:groups.members.add",
  groupsMembersRemove: "flybots:groups.members.remove",
  groupsPost: "flybots:groups.post",
  groupsHistory: "flybots:groups.history",
  groupsRead: "flybots:groups.read",
  groupsOpen: "flybots:groups.open",
  groupsClose: "flybots:groups.close",
  /** A turn parked for its owner (design group-chat, "waiting turns"): the page names `{ groupId, agent, grantSeq }`; the run id never leaves the main process. */
  /** The Qoder Cloud Agents this Flybots manages and whether each can join a group on this computer's VoxLoom (and if not, why). */
  groupsQcaTargets: "flybots:groups.qcaTargets",
  groupsWaitingGet: "flybots:groups.waiting.get",
  groupsWaitingDecide: "flybots:groups.waiting.decide",
  groupsWaitingReply: "flybots:groups.waiting.reply",
  /** Group chat across machines (phase G2): the machines groups can live on and how each is linked; move the home; take it over; take back a post that waits for the home. */
  groupsLinks: "flybots:groups.links",
  groupsMove: "flybots:groups.move",
  groupsTakeover: "flybots:groups.takeover",
  groupsWithdraw: "flybots:groups.withdraw",
  /** Stop: any member ends what is running in a group (SDK 1.4.25, `groupOpenRouting`). */
  groupsStop: "flybots:groups.stop",
  /** Groups with other people (phase G5): invitations (the code stays in the main process: a handle and a fingerprint cross, and main copies it), joining, people and roles, leaving, one's own Agents, the owner's controls, drafts. */
  /** Contacts with people on other computers (C1, docs/design/2026-12-10-p2p-contacts.md). A card never reaches the page: a handle and a fingerprint cross, and main copies it. */
  contactsList: "flybots:contacts.list",
  contactsSync: "flybots:contacts.sync",
  contactsAccept: "flybots:contacts.accept",
  contactsDecline: "flybots:contacts.decline",
  contactsRemove: "flybots:contacts.remove",
  contactsCardCreate: "flybots:contacts.card.create",
  contactsCardCopy: "flybots:contacts.card.copy",
  contactsCardDiscard: "flybots:contacts.card.discard",
  contactsCards: "flybots:contacts.cards",
  contactsCardRevoke: "flybots:contacts.card.revoke",
  contactsPreview: "flybots:contacts.preview",
  contactsConnect: "flybots:contacts.connect",
  contactsRequest: "flybots:contacts.request",
  contactsOpenChat: "flybots:contacts.openChat",
  contactsGrantsGet: "flybots:contacts.grants.get",
  contactsGrantsSet: "flybots:contacts.grants.set",
  contactsPeerAgents: "flybots:contacts.peerAgents",
  contactsPeerAsk: "flybots:contacts.peerAsk",
  contactsGroupInvite: "flybots:contacts.groupInvite",
  contactsGroupInvites: "flybots:contacts.groupInvites",
  contactsGroupInviteAccept: "flybots:contacts.groupInvite.accept",
  contactsGroupInviteDecline: "flybots:contacts.groupInvite.decline",
  /** Teams (src/main/teams.ts). A team code never reaches the page: main copies it, and one that was read is a handle. */
  teamsList: "flybots:teams.list",
  teamsCreate: "flybots:teams.create",
  teamsLeave: "flybots:teams.leave",
  teamsCode: "flybots:teams.code",
  teamsCodeCopy: "flybots:teams.code.copy",
  teamsCodeRevoke: "flybots:teams.code.revoke",
  teamsRead: "flybots:teams.read",
  teamsDiscard: "flybots:teams.discard",
  teamsJoin: "flybots:teams.join",
  teamsSignIn: "flybots:teams.signIn",
  teamsDisconnect: "flybots:teams.disconnect",
  teamsMemberRemove: "flybots:teams.member.remove",
  teamsRole: "flybots:teams.role",
  teamsBotOpen: "flybots:teams.bot.open",
  teamsBotClose: "flybots:teams.bot.close",
  teamsBotAsk: "flybots:teams.bot.ask",
  /** Friends by username (src/main/friends.ts). */
  friendsList: "flybots:friends.list",
  friendsAsk: "flybots:friends.ask",
  friendsAddressCopy: "flybots:friends.address.copy",
  friendsAccept: "flybots:friends.accept",
  friendsRemove: "flybots:friends.remove",
  friendsBlock: "flybots:friends.block",
  groupsInvite: "flybots:groups.invite",
  groupsInviteCopy: "flybots:groups.invite.copy",
  groupsInviteDiscard: "flybots:groups.invite.discard",
  groupsInvitations: "flybots:groups.invitations",
  groupsInvitationRevoke: "flybots:groups.invitations.revoke",
  groupsJoinPreview: "flybots:groups.join.preview",
  groupsJoinAccept: "flybots:groups.join.accept",
  groupsJoinDecline: "flybots:groups.join.decline",
  groupsPeople: "flybots:groups.people",
  groupsPeopleRole: "flybots:groups.people.role",
  groupsPeopleRemove: "flybots:groups.people.remove",
  groupsLeave: "flybots:groups.leave",
  groupsMyAgentsAdd: "flybots:groups.myAgents.add",
  groupsMyAgentsRemove: "flybots:groups.myAgents.remove",
  groupsControlsGet: "flybots:groups.controls.get",
  groupsControlsSet: "flybots:groups.controls.set",
  groupsDraftsList: "flybots:groups.drafts.list",
  groupsDraftsDecide: "flybots:groups.drafts.decide",
  /** How many replies of YOUR Agents are held for you, per group (for the badge on a group row while it is not open). */
  groupsDraftsHeld: "flybots:groups.drafts.held",
  /** Group memory (phase G3): confirm or reject an Agent's pin proposal, remove a pin; the group's memory policy and YOUR Agents' per-group settings; forget what an Agent learnt in a group (a native confirmation when its promoted entries go too). */
  groupsPinsDecide: "flybots:groups.pins.decide",
  groupsPinsRemove: "flybots:groups.pins.remove",
  groupsMemoryGet: "flybots:groups.memory.get",
  groupsMemorySet: "flybots:groups.memory.set",
  groupsMemoryForget: "flybots:groups.memory.forget",
  /** An Agent's Dream report (its group sections) and the owner's decisions on it; which groups' runs may read a memory entry. */
  dreamReportGet: "flybots:dream.report.get",
  dreamReportDecide: "flybots:dream.report.decide",
  memoryShareableSet: "flybots:memory.shareable.set",
  /** Personal memory inspection & management (chat window only). */
  personalMemoryList: "flybots:personalMemory.list",
  personalMemoryRemember: "flybots:personalMemory.remember",
  personalMemoryEdit: "flybots:personalMemory.edit",
  personalMemoryConfirm: "flybots:personalMemory.confirm",
  personalMemoryForget: "flybots:personalMemory.forget",
  personalMemoryDream: "flybots:personalMemory.dream",
  /**
   * Files and pictures (phase G4; the chat window only, quick ask has none). The page names a file by an opaque handle main minted for its window, never a path or
   * bytes: `choose` opens the native dialog in main, `paste` reads the clipboard IMAGE when asked, `drop` carries paths the PRELOAD resolved from dropped `File`s
   * (the page has no way to name a path), `remove`/`private`/`clear` change what is staged, `save`/`open`/`removeFile` act on a file of a group by its handle.
   */
  attachChoose: "flybots:attach.choose",
  attachPaste: "flybots:attach.paste",
  attachDrop: "flybots:attach.drop",
  attachRemove: "flybots:attach.remove",
  attachList: "flybots:attach.list",
  attachPrivate: "flybots:attach.private",
  attachClear: "flybots:attach.clear",
  attachSave: "flybots:attach.save",
  attachSaveAll: "flybots:attach.saveAll",
  attachOpen: "flybots:attach.open",
  attachRemoveFile: "flybots:attach.removeFile",

  // The desktop QCA shell (Task 2): main-window only. `qcaBotId` names a projected
  // Forward bot, never a VoxLoom registry bot; no payload carries a PAT or an origin.
  qcaShellCatalog: "flybots:qcaShell.catalog",
  qcaShellAddConnection: "flybots:qcaShell.addConnection",
  qcaShellWorkspaceConnections: "flybots:qcaShell.workspaceConnections",
  qcaShellConnectionHelp: "flybots:qcaShell.connectionHelp",
  qcaShellAgentSettings: "flybots:qcaShell.agentSettings",
  qcaShellUpdateAgentSettings: "flybots:qcaShell.updateAgentSettings",
  qcaShellOpenCollaboration: "flybots:qcaShell.openCollaboration",
  qcaShellCreateEnvironment: "flybots:qcaShell.createEnvironment",
  qcaShellCreateBot: "flybots:qcaShell.createBot",
  qcaShellSessions: "flybots:qcaShell.sessions",
  qcaShellSession: "flybots:qcaShell.session",
  qcaShellHistory: "flybots:qcaShell.history",
  qcaShellSessionModels: "flybots:qcaShell.sessionModels",
  qcaShellCreateSession: "flybots:qcaShell.createSession",
  qcaShellSend: "flybots:qcaShell.send",
  qcaShellConfirm: "flybots:qcaShell.confirm",
  qcaShellCancel: "flybots:qcaShell.cancel",
  qcaShellAttach: "flybots:qcaShell.attach",
  qcaShellDetach: "flybots:qcaShell.detach",
  qcaShellCredentialState: "flybots:qcaShell.credentialState",
  qcaShellConnect: "flybots:qcaShell.connect",
  qcaShellDisconnect: "flybots:qcaShell.disconnect",
  qcaShellNotificationState: "flybots:qcaShell.notificationState",
  qcaShellRegisterNotifications: "flybots:qcaShell.registerNotifications",
  qcaShellUnregisterNotifications: "flybots:qcaShell.unregisterNotifications",

  // The desktop A2A shell (mobile-A2A plan, Task 3): the main window's two pages only.
  // The page names an imported A2A bot, its runs and text; the key, the certificate pin
  // and the Authorization header stay in the main process (A2aBot.backend attaches them).
  a2aShellBots: "flybots:a2aShell.bots",
  a2aShellPmChat: "flybots:a2aShell.pmChat",
  a2aShellPaste: "flybots:a2aShell.paste",
  a2aShellRemove: "flybots:a2aShell.remove",
  a2aShellRun: "flybots:a2aShell.run",
  a2aShellEvents: "flybots:a2aShell.events",
  a2aShellCancel: "flybots:a2aShell.cancel",
  a2aShellCard: "flybots:a2aShell.card",
  a2aShellHistoryRead: "flybots:a2aShell.historyRead",
  a2aShellHistoryWrite: "flybots:a2aShell.historyWrite",
  a2aPickFiles: "flybots:a2a.pickFiles",
  a2aShowFile: "flybots:a2a.showFile",
  a2aSaveFiles: "flybots:a2a.saveFiles",

} as const
export type InvokeChannel = typeof CHANNELS[keyof typeof CHANNELS]

/** Main to renderer, no reply expected. */
export const EVENT_STATUS_CHANGED = "flybots:app.statusChanged"
export const EVENT_FULLSCREEN_CHANGED = "flybots:window.fullscreenChanged"
/** Main to the main window: show this conversation. */
export const EVENT_OPEN_CONVERSATION = "flybots:app.openConversation"
/** Main to the quick-ask window: it was just shown (focus the input, refresh). */
export const EVENT_QUICK_SHOWN = "flybots:quick.shown"
/** Main to the secure-input window: a request was opened for it (read it with `secure.request`). */
export const EVENT_SECURE_REQUESTED = "flybots:secure.requested"
/** Main to the chat window: the secure-input window ended for a Change (applied, cancelled, expired, not applied). */
export const EVENT_SECURE_ENDED = "flybots:secure.ended"
/**
 * Main to the chat window: something changed in a bot's account (an Agent, the model list, a Change), so the page reads that list again.
 * The payload is `AccountHint` and nothing else: no account id, Agent id, token, origin or sequence number ever reaches the page.
 */
export const EVENT_ACCOUNT_CHANGED = "flybots:app.accountChanged"
/**
 * Main to the chat window: projected events of the groups it has OPEN (`groups.open`), live frames (typing, streamed text) and the state of
 * the stream. The payload is `GroupStreamView` (shared/groups.ts) and nothing else. The quick-ask window gets none.
 */
export const EVENT_GROUP = "flybots:groups.event"
/** Main to the chat window: how far one staged file's upload is (`UploadProgressView`: a handle and two numbers). */
export const EVENT_ATTACH_PROGRESS = "flybots:attach.progress"
/**
 * Main to every window: the colour theme (a `Theme` name from shared/theme.ts, nothing else). The preload sets `data-theme` on `<html>`
 * itself, so the page needs no call for it. The secure-input window is included: it is sent this one-way event and gains no channel it can call.
 */
export const EVENT_THEME_CHANGED = "flybots:app.themeChanged"
export const EVENT_UPDATE_CHANGED = "flybots:updates.changed"
/** Main to the chat window that has a voice call open: what the realtime model heard, says and asks (`VoiceEvent`). */
export const EVENT_VOICE = "flybots:voice.event"
export const EVENT_PM_HUB = "flybots:pm-hub.changed"
export const EVENT_PM_HUB_CHAT = "flybots:pm-hub.chat.changed"
/** Which pages are sent each event (the main process sends to those windows only). */
export const EVENT_SURFACES: { readonly [event: string]: readonly Surface[] } = {
  [EVENT_STATUS_CHANGED]: ["main", "quick"],
  [EVENT_FULLSCREEN_CHANGED]: ["main", "qca"],
  [EVENT_OPEN_CONVERSATION]: ["main"],
  [EVENT_QUICK_SHOWN]: ["quick"],
  [EVENT_SECURE_REQUESTED]: ["secure"],
  [EVENT_SECURE_ENDED]: ["main"],
  [EVENT_ACCOUNT_CHANGED]: ["main"],
  [EVENT_GROUP]: ["main"],
  [EVENT_ATTACH_PROGRESS]: ["main"],
  [EVENT_THEME_CHANGED]: ["main", "quick", "secure", "qca"],
  [EVENT_UPDATE_CHANGED]: ["main"],
  [EVENT_VOICE]: ["main"],
  [EVENT_PM_HUB]: ["main"],
  [EVENT_PM_HUB_CHAT]: ["main"],
}
/** Each live run has its own channel, so a renderer listens to exactly the runs it asked for. */
export const runChannel = (runId: string): string => `flybots:run:${runId}`
/** Forward session and event ids as the API spells them; a session id can therefore never name another channel. */
export const QCA_SESSION_ID = /^sess_[\w-]{1,128}$/u
export const QCA_EVENT_ID = /^evt_[\w-]{1,128}$/u
/** Each attached QCA session streams on its own channel (main window only). */
export const qcaSessionChannel = (sessionId: string): string => `flybots:qcaSession:${sessionId}`
/** Each A2A shell run streams on its own channel (main window only), like the local runs. */
export const a2aRunChannel = (runId: string): string => `flybots:a2aRun:${runId}`

// ---------------------------------------------------------------- payloads

/** What the page learns from a bot's account event stream: which list to read again. A hint, never content. `reset`: events may have been missed, read all. */
export const ACCOUNT_HINT_KINDS = ["agents", "models", "changes", "groups", "pins", "dream", "watches", "wake", "twin_drafts", "contacts", "teams", "friends", "a2a_approval", "a2a_inbound", "reset"] as const
export type AccountHintKind = typeof ACCOUNT_HINT_KINDS[number]
/** `groups`: a group changed or had activity; `groupId` says which when the engine did (read the group list again, and that group if it is open). It is the only identifier a hint ever carries. */
export type AccountHint =
  | { botId: string; kind: Exclude<AccountHintKind, "groups" | "pins" | "dream" | "wake" | "a2a_approval"> }
  | { botId: string; kind: "groups"; groupId?: string }
  /** `pins`: a pin or a pin proposal of this group changed (read the group again). */
  | { botId: string; kind: "pins"; groupId: string }
  /** `dream`: this Agent's Dream wrote a report with group sections (read it again). The Agent is named as the page already knows it. */
  | { botId: string; kind: "dream"; agent: AgentTarget }
  /** `wake`: the engine started a turn in this conversation by itself to wake the Agent with finished background work. Read the conversation again (it streams like a run you started) or, when it is not open, mark the Agent unread. Names only what the page already knows. */
  | { botId: string; kind: "wake"; agent: AgentTarget; conversationId: string }
  /** `a2a_approval`: an inbound A2A task is parked waiting for the owner's approval. Names the task and its owner with a count of held calls; the approval payloads never cross (decide it on the engine's Console). */
  | { botId: string; kind: "a2a_approval"; ownerAccountId: string; taskId: string; count: number }
/** Rebuilds a hint from whatever arrived on the event channel, or null: a different shape (extra fields included) is dropped, not trimmed. */
export function parseAccountHint(raw: unknown): AccountHint | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const keys = Object.keys(raw)
  if (!keys.includes("botId") || !keys.includes("kind")) return null
  const { botId, kind } = raw as Record<string, unknown>
  if (typeof botId !== "string" || !OPAQUE_ID.test(botId)) return null
  if (!(ACCOUNT_HINT_KINDS as readonly unknown[]).includes(kind)) return null
  if (kind === "groups") {
    if (keys.length === 2) return { botId, kind }
    const { groupId } = raw as Record<string, unknown>
    return keys.length === 3 && keys.includes("groupId") && typeof groupId === "string" && GROUP_ID.test(groupId) ? { botId, kind, groupId } : null
  }
  if (kind === "pins") {
    const { groupId } = raw as Record<string, unknown>
    return keys.length === 3 && keys.includes("groupId") && typeof groupId === "string" && GROUP_ID.test(groupId) ? { botId, kind, groupId } : null
  }
  if (kind === "dream") {
    const { agent } = raw as Record<string, unknown>
    if (keys.length !== 3 || !keys.includes("agent") || typeof agent !== "object" || agent === null || Array.isArray(agent)) return null
    const a = agent as Record<string, unknown>
    if (Object.keys(a).length !== 2 || typeof a.ownerAccountId !== "string" || typeof a.agentId !== "string" || !OPAQUE_ID.test(a.ownerAccountId) || !OPAQUE_ID.test(a.agentId)) return null
    return { botId, kind, agent: { ownerAccountId: a.ownerAccountId, agentId: a.agentId } }
  }
  if (kind === "wake") {
    const { agent, conversationId } = raw as Record<string, unknown>
    if (keys.length !== 4 || !keys.includes("agent") || !keys.includes("conversationId") || typeof agent !== "object" || agent === null || Array.isArray(agent)) return null
    const a = agent as Record<string, unknown>
    if (Object.keys(a).length !== 2 || typeof a.ownerAccountId !== "string" || typeof a.agentId !== "string" || !OPAQUE_ID.test(a.ownerAccountId) || !OPAQUE_ID.test(a.agentId)) return null
    return typeof conversationId === "string" && CONVERSATION_ID.test(conversationId) ? { botId, kind, agent: { ownerAccountId: a.ownerAccountId, agentId: a.agentId }, conversationId } : null
  }
  if (kind === "a2a_approval") {
    const { ownerAccountId, taskId, count } = raw as Record<string, unknown>
    if (keys.length !== 5 || !keys.includes("ownerAccountId") || !keys.includes("taskId") || !keys.includes("count")) return null
    if (typeof ownerAccountId !== "string" || !OPAQUE_ID.test(ownerAccountId) || typeof taskId !== "string" || !OPAQUE_ID.test(taskId)) return null
    return typeof count === "number" && Number.isInteger(count) && count >= 1 && count <= 64 ? { botId, kind, ownerAccountId, taskId, count } : null
  }
  if (keys.length !== 2) return null
  return { botId, kind: kind as Exclude<AccountHintKind, "groups" | "pins" | "dream" | "wake" | "a2a_approval"> }
}

export interface AgentTarget { ownerAccountId: string; agentId: string }
export type BotTestPayload = { agentUrl: string; key?: string } | { botId: string } | { acp: AcpTargetPayload }
export interface AcpTargetPayload { preset: AcpPresetId; command?: string }
const acpTarget = (raw: unknown): AcpTargetPayload => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new IpcValidationError("acp must name a preset")
  const r = raw as Record<string, unknown>
  const keys = Object.keys(r)
  if (!keys.includes("preset") || keys.some(key => key !== "preset" && key !== "command")) throw new IpcValidationError("acp accepts preset and command only")
  if (!isAcpPresetId(r.preset)) throw new IpcValidationError("Unknown ACP preset.")
  const command = checkAcpCommand(r.command)
  if (!command.ok) throw new IpcValidationError(command.message)
  return { preset: r.preset, ...(command.value === undefined ? {} : { command: command.value }) }
}
export type AddBotPayload = { name: string; agentUrl: string; key?: string } | { name: string; acp: AcpTargetPayload }
export interface A2aSharingPatch { enabled?: boolean; host?: string | null; port?: number | null }
export interface P2pRelayPatch { enabled?: boolean; url?: string | null; certPin?: string | null }
export interface SettingsPatch {
  shortcut?: string
  voxloomBin?: string | null
  dataDir?: string | null
  dwsBin?: string | null
  launchAtLogin?: boolean
  proxy?: ProxySettings
  a2aSharing?: A2aSharingPatch
  p2pRelay?: P2pRelayPatch
  stripImageMetadata?: boolean
  appearOffline?: boolean
  theme?: Theme
}
export interface BundleExportPayload { botId: string; agent: AgentTarget; memory: BundleMemoryChoice; knowledge: BundleKnowledgeChoice }
export interface NewAgentPayload { botId: string; submission: string; name: string; purpose?: string; skills: string[]; /** One id from `models.list`; absent: the default model. */ model?: string; /** A level the chosen model offers, `auto`, or null/absent for the model default. */ thinkingEffort?: string | null }

// ---------------------------------------------------------------- desktop A2A shell (mobile-A2A plan, Task 3)

/** One run operation of the desktop A2A shell. The page names a bot, a run, a conversation and text only. */
export type A2aPickedFile = { handle: string; name: string; sizeBytes: number; mediaType: string }
export type A2aShowFile = { botId: string; runId: string; revisionId: string; name: string; action: "preview" | "save" }
/** Several files of one run, saved together as one ZIP. */
export type A2aSaveFiles = { botId: string; runId: string; files: Array<{ revisionId: string; name: string }> }
export type A2aShellRunInput =
  | { op: "start"; botId: string; agent: AgentTarget; input: string; conversation?: string; context?: RunContextItem[]; handles?: string[] }
  | { op: "get"; botId: string; runId: string }
  | { op: "reply"; botId: string; runId: string; expectedRevision: number; message: string }
  | { op: "history"; botId: string; conversationId: string; limit?: number }
  | { op: "recent"; botId: string; limit?: number }

export type A2aRecentRun = { conversationId: string; run: RunView }

/** What the card channel answers: the vendored meta and agent rows of one A2A peer. No credential is in either. */
export interface A2aCardView { meta: Meta; agents: AgentInfo[] }

/** One frame of an A2A shell run stream: the vendored logged events in order, then one end (the final run view, or the error). */
export type A2aRunStreamMessage =
  | { type: "event"; event: LoggedRunEvent }
  | { type: "end"; run: RunView | null; error: IpcError | null }

export interface Payloads {
  [CHANNELS.appStatus]: undefined
  [CHANNELS.fullscreenStatus]: undefined
  [CHANNELS.fullscreenExit]: undefined
  /** The main window's two pages: the QCA workspace (default) and the complete local VoxLoom app. The page names one; the main process loads the file. */
  [CHANNELS.appPage]: { page: AppPage; section?: "agent-links" }
  [CHANNELS.pmLink]: import("../../vendor/pm-link/contracts.ts").Command
  [CHANNELS.pmHub]: import("./pm-hub-types.ts").PmHubCommand
  [CHANNELS.pmHubChat]: PmChatInput
  /** How many things in the chat window have new activity (the one number the app icon shows). The page is the source; main never counts. */
  [CHANNELS.unreadReport]: { count: number }
  [CHANNELS.botsList]: { botId?: string }
  [CHANNELS.agentsList]: { botId: string }
  [CHANNELS.pzone]: { botId: string; agent: AgentTarget; command: PlazaCommand }
  [CHANNELS.conversationsList]: { botId: string }
  [CHANNELS.conversationsRuns]: { botId: string; conversationId: string }
  [CHANNELS.runsStart]: { botId: string; agent: AgentTarget; input: string; conversation: string; attachClipboard?: true; /** Handles of staged pictures (the chat window only; at most 8). */ images?: string[] }
  [CHANNELS.runsAttach]: { botId: string; runId: string }
  [CHANNELS.runsGet]: { botId: string; runId: string }
  [CHANNELS.runsReply]: { botId: string; runId: string; expectedRevision: number; message: string }
  [CHANNELS.runsSteer]: { botId: string; runId: string; inputId: string; message: string }
  /** `where` (only with `approve`, only for an Agent's proposal to create an Agent on a named machine): `there` creates it on that machine and rejects the proposal here; `here` creates it on the machine it was proposed on. */
  [CHANNELS.runsApprove]: { botId: string; runId: string; approvalId: string; expectedRevision: number; decision: ApprovalDecision; where?: PlaceChoice }
  [CHANNELS.runsCancel]: { botId: string; runId: string }
  /** `after`: the `nextAfter` of the previous page (0 or absent: from the start). */
  [CHANNELS.runsActivity]: { botId: string; runId: string; after?: number }
  [CHANNELS.runsMetrics]: { botId: string; ownerAccountId: string; runIds: string[] }
  [CHANNELS.agentExchanges]: AgentTarget & { botId?: string }
  [CHANNELS.openExternal]: { url: string }
  [CHANNELS.sidecarRetry]: { botId?: string }
  [CHANNELS.sidecarRestart]: undefined
  /** `host` is an ssh destination (shared/remote-host.ts); the main process asks the user to confirm it natively. */
  [CHANNELS.peersList]: undefined
  [CHANNELS.peersSetPair]: { firstBotId: string; secondBotId: string; enabled: boolean }
  [CHANNELS.peersSetQcaHost]: { botId: string; serverId: string | null }
  [CHANNELS.serversAdd]: { host: string; name?: string; /** Add it as the main computer (its engine stays). */ home?: true }
  /** The local VoxLoom's id makes this computer the main one again. */
  [CHANNELS.serversSetHome]: { botId: string }
  [CHANNELS.serversStopResident]: { botId: string }
  /** Whether the main computer may work on this one (confirmed natively). */
  [CHANNELS.computersAccess]: { allowed: boolean }
  /** Whether Agents may operate this computer's apps and browser (confirmed natively). */
  [CHANNELS.desktopToolsSet]: { on: boolean }
  /** The computer the person is on: `self`, `main` or a computer's id. */
  [CHANNELS.computersChoose]: { choice: string }
  /** Takes a computer that is not connected off the main computer's list. */
  [CHANNELS.computersForget]: { id: string }
  /** The password is asked for in the secure window. Without `origin`, the server this build names. */
  [CHANNELS.accountSignIn]: { origin?: string; username: string; register?: true }
  [CHANNELS.accountCodeSignIn]: { code: string }
  [CHANNELS.accountCode]: undefined
  [CHANNELS.accountCodeState]: undefined
  [CHANNELS.accountSignOut]: undefined
  /** This computer as the one others sign in to. */
  [CHANNELS.accountMergePlan]: undefined
  [CHANNELS.accountMerge]: undefined
  [CHANNELS.accountBackup]: { on: boolean }
  [CHANNELS.accountBackupNow]: undefined
  [CHANNELS.accountBringBack]: undefined
  [CHANNELS.backups]: undefined
  [CHANNELS.backupsRestore]: { id: string }
  [CHANNELS.backupsDelete]: { id: string }
  [CHANNELS.accountHost]: undefined
  [CHANNELS.accountHostOpen]: { origin: string }
  [CHANNELS.accountHostClose]: undefined
  [CHANNELS.accountHostPassword]: undefined
  [CHANNELS.botsAdd]: AddBotPayload
  [CHANNELS.qcaCatalog]: QcaRegionInput | undefined
  [CHANNELS.qcaCredential]: QcaRegionInput
  [CHANNELS.qcaSetup]: QcaSetup
  [CHANNELS.botsRemove]: { botId: string }
  [CHANNELS.botsRevokeCollab]: { botId: string }
  [CHANNELS.botsTest]: BotTestPayload
  [CHANNELS.a2aPublish]: AgentTarget & { rotate?: boolean }
  [CHANNELS.cardsDetectClipboard]: undefined
  [CHANNELS.a2aShareRefresh]: { handle: string; revision: number }
  [CHANNELS.a2aShareCopy]: { handle: string }
  [CHANNELS.a2aShareSaveFile]: { handle: string }
  [CHANNELS.a2aShareCancel]: { handle: string }
  [CHANNELS.a2aImport]: undefined
  [CHANNELS.a2aImportPreview]: A2aImportSourcePayload
  [CHANNELS.a2aImportConfirm]: { handle: string; name: string; allowPrivate: boolean }
  [CHANNELS.a2aImportCancel]: { handle: string }
  [CHANNELS.a2aRefreshAgent]: { botId: string; ref: string }
  [CHANNELS.a2aRemoveAgent]: { botId: string; ref: string }
  [CHANNELS.a2aInvitesList]: { botId: string }
  [CHANNELS.a2aInvitesUpdate]: { botId: string; tokenId: string; label?: string | null; wakeOnInbound?: boolean }
  [CHANNELS.a2aInvitesRevoke]: { botId: string; tokenId: string }
  [CHANNELS.a2aInboxList]: { botId: string; agent: AgentTarget; limit?: number; after?: string; caller?: string }
  [CHANNELS.a2aInboxGet]: { botId: string; agent: AgentTarget; taskId: string }
  [CHANNELS.a2aInboundPolicyGet]: { botId: string }
  [CHANNELS.a2aInboundPolicySet]: { botId: string; defaultMode?: A2aInboundModeView; agentId?: string; mode?: A2aInboundModeView | null }
  [CHANNELS.a2aMigrateLegacy]: { botId: string }
  [CHANNELS.a2aGrantsList]: { botId: string; agent: AgentTarget }
  [CHANNELS.a2aGrantsSet]: { botId: string; agent: AgentTarget; caller: string; grant: A2aGrantInputView }
  [CHANNELS.settingsGet]: undefined
  [CHANNELS.checkForUpdates]: undefined
  [CHANNELS.updatesStatus]: undefined
  [CHANNELS.updatesCheck]: undefined
  [CHANNELS.updatesDownload]: undefined
  [CHANNELS.updatesOpenPage]: undefined
  [CHANNELS.settingsUpdate]: SettingsPatch
  [CHANNELS.quickLoad]: undefined
  [CHANNELS.quickSave]: QuickPrefs
  [CHANNELS.quickClipboard]: undefined
  [CHANNELS.quickHide]: undefined
  [CHANNELS.quickResize]: { height: number }
  [CHANNELS.quickOpen]: OpenTarget
  [CHANNELS.quickShowMain]: undefined
  [CHANNELS.bundlesExport]: BundleExportPayload
  [CHANNELS.bundlesImportPreview]: { botId: string }
  [CHANNELS.bundlesImportConfirm]: { handle: string; confirm: string }
  [CHANNELS.bundlesImportCancel]: { handle: string }
  [CHANNELS.changesList]: { botId: string; state?: ChangeStateName }
  [CHANNELS.changesGet]: { botId: string; changeId: string }
  /** `where`: see runs.approve. Only with `approve`. */
  [CHANNELS.changesDecide]: { botId: string; changeId: string; decision: ApprovalDecision; digest: string; where?: PlaceChoice }
  [CHANNELS.changesUndo]: { botId: string; changeId: string }
  /** Standing approvals (design D5). The page names a bot and an approval id, never a control tool; main forwards to VoxLoom. */
  [CHANNELS.standingList]: { botId: string }
  [CHANNELS.standingRevoke]: { botId: string; approvalId: string }
  /** `ttlSeconds`: how long the standing approval lasts from now; null removes the expiry (until revoked). */
  [CHANNELS.standingSetTtl]: { botId: string; approvalId: string; ttlSeconds: number | null }
  /** `skills`: the names the dialog showed and the user left ticked. `submission`: the dialog's id for this Create; a retry of the same submission reuses the creation (no second Agent). */
  [CHANNELS.agentsCreate]: NewAgentPayload
  /** Permanently deletes an owned VoxLoom Agent (or removes a legacy ACP bot); only called after an explicit two-step confirmation. */
  [CHANNELS.agentsDelete]: { botId: string; ref: string }
  /** The second step again for an Agent that exists without its skills. */
  [CHANNELS.agentsAttachSkills]: { botId: string; ref: string; skills: string[] }
  /** `icon`: one of the app's own icons, or null to go back to the default. */
  [CHANNELS.agentsSetIcon]: { botId: string; ref: string; icon: string | null }
  /** `model`: an id from `models.list`, or null to follow the default model again. The pick is the owner's confirmation of that one change. */
  [CHANNELS.agentsSetModel]: { botId: string; ref: string; model: string | null }
  /** `effort`: a level the Agent's model offers, `auto`, or null for the model default. The pick is the owner's confirmation of that one change. */
  [CHANNELS.agentsSetEffort]: { botId: string; ref: string; effort: string | null }
  [CHANNELS.skillsList]: { botId: string }
  [CHANNELS.skillsInspect]: { botId: string; name: string }
  [CHANNELS.skillsAgentList]: { botId: string; agent: AgentTarget }
  [CHANNELS.skillsInstall]: SkillInstallInput
  [CHANNELS.skillsPickLocal]: { botId: string; target: SkillInstallTarget; force?: boolean }
  [CHANNELS.skillsUpdate]: { botId: string; name: string }
  [CHANNELS.skillsRemove]: { botId: string; name: string }
  [CHANNELS.skillsDetach]: { botId: string; ref: string; skills: string[] }
  [CHANNELS.skillsRemoveFromAgent]: { botId: string; ref: string; name: string }
  [CHANNELS.skillsSourceHosts]: { botId: string }
  [CHANNELS.skillsSetSourceHosts]: { botId: string; hosts: string[] }
  [CHANNELS.mcpList]: { botId: string }
  [CHANNELS.mcpTest]: { botId: string; serverId: string }
  [CHANNELS.mcpAdd]: McpAddInput
  [CHANNELS.mcpUpdate]: McpUpdateInput
  [CHANNELS.mcpRotateCredentials]: { botId: string; serverId: string }
  [CHANNELS.mcpRemove]: { botId: string; serverId: string }
  [CHANNELS.mcpSetMounts]: { botId: string; serverId: string; agentRefs: string[] }
  [CHANNELS.marketplaceSearch]: MarketplaceSearchInput
  [CHANNELS.marketplaceApply]: MarketplaceSelection
  [CHANNELS.onboardingList]: undefined
  /** `on`: the conversation is in setup mode (the main process then attaches the interview note to its runs); off ends it. */
  [CHANNELS.onboardingSet]: { conversationId: string; on: boolean }
  /** The Add a model form, built from what the server says the tool takes. */
  [CHANNELS.modelsSpec]: { botId: string }
  [CHANNELS.modelsDiscover]: undefined
  [CHANNELS.modelsDiscoverProvider]: { baseUrl: string; apiFormat?: string; apiKey?: string }
  [CHANNELS.modelsUseLocal]: LocalModelChoice
  /** The non-secret arguments. The page never names a tool: this call is the one Change the main process creates, then it opens the secure-input window for the key. */
  [CHANNELS.modelsAdd]: { botId: string; values: ModelAddValues }
  [CHANNELS.modelsConnectTOne]: { botId: string }
  /** The models a new Agent can be given (ids and labels only). */
  [CHANNELS.modelsList]: { botId: string }
  [CHANNELS.modelsSetDefault]: { botId: string; modelId: string }
  [CHANNELS.providersList]: { botId: string }
  [CHANNELS.providersDiscover]: { botId: string; providerId: string }
  [CHANNELS.providersUpdate]: { botId: string; providerId: string; label: string; baseUrl: string; apiFormat: "openai" | "openai-responses" | "anthropic"; models: string[]; sharedModels?: string[]; modelCapabilities?: import("./model.ts").DeclaredModelCapabilities; revision?: number }
  [CHANNELS.providersRotateKey]: { botId: string; providerId: string; revision?: number }
  [CHANNELS.providersRemove]: { botId: string; providerId: string; revision?: number }
  /** Realtime voice (src/main/voice.ts). The key is typed in the secure-input window; none of these calls carries one. */
  [CHANNELS.voiceList]: undefined
  [CHANNELS.voiceSave]: VoiceProviderInput
  [CHANNELS.voiceKey]: { id: string }
  [CHANNELS.voiceRemove]: { id: string }
  [CHANNELS.voiceDefault]: VoiceDefault
  [CHANNELS.voiceRefreshModels]: { id: string }
  [CHANNELS.voiceStart]: { agentName: string; recap: string }
  [CHANNELS.voiceAudio]: { callId: string; pcm: string }
  [CHANNELS.voicePlayed]: { callId: string; itemId: string; ms: number }
  [CHANNELS.voiceAnswer]: { callId: string; askId: string; text: string }
  [CHANNELS.voiceStop]: { callId: string }
  [CHANNELS.imagegenList]: { botId: string }
  [CHANNELS.imagegenAdd]: { botId: string; providerId: string; label: string; adapter: ImagegenAdapterKind; baseUrl: string; models: string[]; defaultModel?: string; size?: string; quality?: ImagegenQuality; watermark?: boolean; setDefault?: boolean }
  [CHANNELS.imagegenUpdate]: { botId: string; providerId: string; keyProviderId?: string; label?: string; adapter?: ImagegenAdapterKind; baseUrl?: string; models?: string[]; defaultModel?: string; size?: string; quality?: ImagegenQuality; watermark?: boolean; setDefault?: boolean; revision?: number }
  [CHANNELS.imagegenRotateKey]: { botId: string; providerId: string; revision?: number }
  [CHANNELS.imagegenRemove]: { botId: string; providerId: string; revision?: number }
  [CHANNELS.imagegenSetDefault]: { botId: string; providerId?: string; model?: string }
  [CHANNELS.schedulesList]: { botId: string; agentId?: string }
  [CHANNELS.dingTalkDuties]: DutyRequest
  [CHANNELS.dingTalkRobots]: { botId: string }
  [CHANNELS.dingTalkRobotChat]: { botId: string; conversation: string }
  [CHANNELS.dingTalkRobotChatClear]: { botId: string; conversation: string }
  [CHANNELS.twinDraftsList]: { botId: string; status?: TwinDraftStatusView }
  [CHANNELS.twinDraftsDecide]: { botId: string; draftId: string; revision: number; digest: string; decision: "approve" | "reject"; text?: string }
  [CHANNELS.schedule]: import("./model.ts").ScheduleRequest
  [CHANNELS.watchesList]: { botId: string; agentId?: string; status?: "active" | "all" }
  [CHANNELS.watchesCheck]: { botId: string; watchId: string }
  [CHANNELS.watchesCancel]: { botId: string; watchId: string }
  [CHANNELS.mcpOAuthStart]: { botId: string; serverId: string }
  [CHANNELS.mcpOAuthStatus]: { botId: string; serverId: string }
  /** Opens the secure-input window for a pending Change that has fields (the card's "Enter in secure window…"). */
  [CHANNELS.secureOpen]: { botId: string; changeId: string }
  /** Secure-input window only: the one request it was opened for. */
  [CHANNELS.secureRequest]: undefined
  /** Secure-input window only: the typed values, once, to the main process. Never echoed, stored or logged. */
  [CHANNELS.secureSubmit]: { requestId: string; values: Record<string, string> }
  [CHANNELS.secureCancel]: { requestId: string }
  /** Secure-input window only: opens a native file dialog in the main process for one `file` field; main reads and holds the content, the page gets a name and a size. */
  [CHANNELS.secureChooseFile]: { requestId: string; field: string }
  /** Secure-input window only: drops the file content main holds for that field. */
  [CHANNELS.secureClearFile]: { requestId: string; field: string }
  [CHANNELS.imeAsset]: { name: ImeAssetName }

  /** Group chat (design 2026-11-25-group-chat.md, G1). The page names a group by the id the list gave it and an Agent by the ref the member list gave it. */
  /** Every group of every connected engine, one row each (de-duplicated by `groupId`): groups belong to the person, not to the selected bot. */
  [CHANNELS.groupsList]: undefined
  [CHANNELS.groupsGet]: { botId: string; groupId: string }
  [CHANNELS.groupsCreate]: { botId: string; name: string; agents: AgentTarget[]; routing?: GroupRoutingView }
  /** `waitSeconds`: how long a turn that needs you waits (60 to 86,400). */
  [CHANNELS.groupsUpdate]: { botId: string; groupId: string; name?: string; routing?: GroupRoutingView; waitSeconds?: number; files?: GroupFilesPatch }
  [CHANNELS.groupsDelete]: { botId: string; groupId: string }
  [CHANNELS.groupsMembersAdd]: { botId: string; groupId: string; agents: AgentTarget[] }
  [CHANNELS.groupsMembersRemove]: { botId: string; groupId: string; agent: AgentTarget }
  /** `eventId`: chosen by the page per message; a retry with the same id never posts twice. `mentions`: member Agents addressed besides the `@names` in the text (checked against the current members in the main process). */
  [CHANNELS.groupsPost]: { botId: string; groupId: string; eventId: string; text: string; mentions?: AgentTarget[]; replyTo?: string; /** Handles of staged files (at most 10); the text may then be empty. */ attachments?: string[] }
  /** A page of the log: the events just before `before`, or after `after`, or neither (the newest). At most `GROUP_LIMITS.page` events. */
  [CHANNELS.groupsHistory]: { botId: string; groupId: string; after?: number; before?: number; limit?: number }
  [CHANNELS.groupsRead]: { botId: string; groupId: string; seq: number }
  /** Starts the live subscription of one group for this window (events arrive on `EVENT_GROUP`), replaying after `after` (absent: the newest events). */
  [CHANNELS.groupsOpen]: { botId: string; groupId: string; after?: number }
  [CHANNELS.groupsClose]: { botId: string; groupId: string }
  [CHANNELS.groupsQcaTargets]: undefined
  [CHANNELS.groupsWaitingGet]: { botId: string; groupId: string; agent: AgentTarget; grantSeq: number }
  /** `expectedRevision`: the approval's own revision when it has one, else the run's, as `groups.waiting.get` answered. Only approve or reject: a group has no "always allow". */
  [CHANNELS.groupsWaitingDecide]: { botId: string; groupId: string; agent: AgentTarget; grantSeq: number; approvalId: string; expectedRevision: number; decision: "approve" | "reject" }
  [CHANNELS.groupsWaitingReply]: { botId: string; groupId: string; agent: AgentTarget; grantSeq: number; expectedRevision: number; message: string }
  [CHANNELS.groupsLinks]: undefined
  /** Moves the group's home to the machine `to` (a bot id the machine list gave). The old home must answer; the other engines are pointed at the new one. */
  [CHANNELS.groupsMove]: { groupId: string; to: string }
  /** The home cannot be reached: the machine `to` (which holds a copy) takes the group over. The native confirmation is shown by the main process, never by the page. */
  [CHANNELS.groupsTakeover]: { groupId: string; to: string }
  /** Takes back a post that is waiting for the home (answered with the group as it is now). */
  [CHANNELS.groupsWithdraw]: { botId: string; groupId: string; eventId: string }
  /** Ends whatever is running in the group and stops any free conversation, free for all or `@all` chain (the routing stays). Any member may; it is routed like a post (the home, or a copy that passes it on). */
  [CHANNELS.groupsStop]: { botId: string; groupId: string }
  [CHANNELS.contactsList]: undefined
  [CHANNELS.contactsSync]: undefined
  [CHANNELS.contactsAccept]: { contactId: string }
  [CHANNELS.contactsDecline]: { contactId: string }
  /** The main process asks the native confirmation before it ends the contact. */
  [CHANNELS.contactsRemove]: { contactId: string }
  [CHANNELS.contactsCardCreate]: { note?: string; expiresInDays?: number; reusable?: boolean; rotate?: boolean }
  [CHANNELS.contactsCardCopy]: { handle: string }
  /** Drops a card made here or a card read for a preview (the dialog closed). */
  [CHANNELS.contactsCardDiscard]: { handle: string }
  [CHANNELS.contactsCards]: undefined
  [CHANNELS.contactsCardRevoke]: { inviteId: string }
  /** `clipboard`: main reads the clipboard on this press. `text`: a card the person typed or pasted into the field. */
  [CHANNELS.contactsPreview]: { source: { mode: "clipboard" } | { mode: "text"; code: string } }
  /** `allowPrivate`: the person said yes to the sentence that names a private-network address (required when the preview said so). */
  [CHANNELS.contactsConnect]: { handle: string; allowPrivate: boolean }
  [CHANNELS.contactsRequest]: { address: string; note?: string }
  /** 1-click direct chat (DM) with an active contact. */
  [CHANNELS.contactsOpenChat]: { contactId: string }
  /** C2: read or update per-contact Agent grants and group-invite permission. */
  [CHANNELS.contactsGrantsGet]: { contactId: string }
  [CHANNELS.contactsGrantsSet]: { contactId: string } & ContactGrantsInput
  /** C2: list a contact's shared Agents and ask one over the signed contact link. */
  [CHANNELS.contactsPeerAgents]: { contactId: string }
  [CHANNELS.contactsPeerAsk]: { contactId: string; agentId: string; message: string; conversationId?: string }
  /** C4: invite an active contact into a group, list contact group invites, accept or decline one. */
  [CHANNELS.contactsGroupInvite]: { contactId: string; groupId: string; note?: string; expiresInDays?: number }
  [CHANNELS.contactsGroupInvites]: undefined
  [CHANNELS.contactsGroupInviteAccept]: { inviteId: string; agents: AgentTarget[]; asHumanOnly: boolean }
  [CHANNELS.contactsGroupInviteDecline]: { inviteId: string }
  [CHANNELS.teamsList]: undefined
  [CHANNELS.teamsCreate]: { botId: string; name: string; description?: string }
  [CHANNELS.teamsLeave]: { botId: string; teamId: string }
  [CHANNELS.teamsCode]: { botId: string; teamId: string }
  [CHANNELS.teamsCodeCopy]: { botId: string; teamId: string; reset: boolean }
  [CHANNELS.teamsCodeRevoke]: { botId: string; teamId: string }
  [CHANNELS.teamsRead]: undefined
  [CHANNELS.teamsDiscard]: { handle: string }
  [CHANNELS.teamsJoin]: { handle: string }
  [CHANNELS.teamsSignIn]: { handle: string; username: string; register: boolean }
  [CHANNELS.teamsDisconnect]: undefined
  [CHANNELS.teamsMemberRemove]: { botId: string; teamId: string; accountId: string }
  [CHANNELS.teamsRole]: { botId: string; teamId: string; accountId: string; role: "admin" | "member" }
  [CHANNELS.teamsBotOpen]: { botId: string; teamId: string; agentId: string; dailyRuns?: number }
  [CHANNELS.teamsBotClose]: { botId: string; teamId: string; agent: AgentTarget }
  [CHANNELS.teamsBotAsk]: { botId: string; teamId: string; agent: AgentTarget; message: string; conversationId?: string }
  [CHANNELS.friendsList]: undefined
  [CHANNELS.friendsAsk]: { botId: string; username: string; note?: string }
  [CHANNELS.friendsAddressCopy]: { botId: string }
  [CHANNELS.friendsAccept]: { botId: string; requestId: string }
  [CHANNELS.friendsRemove]: { botId: string; requestId: string }
  [CHANNELS.friendsBlock]: { botId: string; username: string; on: boolean }
  [CHANNELS.groupsInvite]: { botId: string; groupId: string; note?: string; expiresInDays?: number; reusable?: boolean; rotate?: boolean }
  [CHANNELS.groupsInviteCopy]: { handle: string }
  [CHANNELS.groupsInviteDiscard]: { handle: string }
  [CHANNELS.groupsInvitations]: { botId: string; groupId: string }
  [CHANNELS.groupsInvitationRevoke]: { botId: string; groupId: string; invitationId: string }
  /** `clipboard`: main reads the clipboard on this press. `text`: a code the person typed or pasted into the field. `botId`: the computer that will hold the copy (absent: this computer). */
  [CHANNELS.groupsJoinPreview]: { source: { mode: "clipboard" } | { mode: "text"; code: string }; botId?: string; allowPrivate?: boolean }
  [CHANNELS.groupsJoinAccept]: { handle: string; botId: string; agents: AgentTarget[]; asHumanOnly: boolean }
  [CHANNELS.groupsJoinDecline]: { handle: string }
  [CHANNELS.groupsPeople]: { botId: string; groupId: string }
  [CHANNELS.groupsPeopleRole]: { botId: string; groupId: string; person: string; role: PersonRole }
  [CHANNELS.groupsPeopleRemove]: { botId: string; groupId: string; person: string }
  [CHANNELS.groupsLeave]: { botId: string; groupId: string }
  [CHANNELS.groupsMyAgentsAdd]: { botId: string; groupId: string; agents: AgentTarget[] }
  [CHANNELS.groupsMyAgentsRemove]: { botId: string; groupId: string; agent: AgentTarget }
  [CHANNELS.groupsControlsGet]: { botId: string; groupId: string; agent: AgentTarget }
  [CHANNELS.groupsControlsSet]: { botId: string; groupId: string; agent: AgentTarget; controls: AgentControlsView }
  [CHANNELS.groupsDraftsList]: { botId: string; groupId: string; agent: AgentTarget }
  [CHANNELS.groupsDraftsDecide]: { botId: string; groupId: string; agent: AgentTarget; grantSeq: number; decision: "approve" | "reject" }
  [CHANNELS.groupsDraftsHeld]: undefined
  /** Confirms or rejects an Agent's pin proposal (a person's decision; it goes to the group's home). */
  [CHANNELS.groupsPinsDecide]: { botId: string; groupId: string; pinId: string; decision: "confirm" | "reject" }
  [CHANNELS.groupsPinsRemove]: { botId: string; groupId: string; pinId: string }
  [CHANNELS.groupsMemoryGet]: { botId: string; groupId: string }
  /** Either the group's policy (to its home), or one of YOUR Agents' settings for the group (to the engine the Agent runs on). */
  [CHANNELS.groupsMemorySet]: { botId: string; groupId: string; policy: GroupMemoryPolicy } | { botId: string; groupId: string; agent: AgentTarget; promote?: PromoteSetting; onLeave?: OnLeaveSetting }
  /** `alsoPromoted`: the entries of the Agent's memory that came from this group go too. The native confirmation for that is shown by the main process, never by the page. */
  [CHANNELS.groupsMemoryForget]: { botId: string; groupId: string; agent: AgentTarget; alsoPromoted: boolean }
  [CHANNELS.dreamReportGet]: { botId: string; agent: AgentTarget }
  [CHANNELS.dreamReportDecide]: { botId: string; agent: AgentTarget } & DreamDecisionInput
  /** `shareable`: null, "groups" or "group:<groupId>"; `entryId` is the memory entry a confirmed candidate carries. */
  [CHANNELS.memoryShareableSet]: { botId: string; agent: AgentTarget; entryId: string; shareable: string | null }
  [CHANNELS.personalMemoryList]: { botId: string; agent: AgentTarget }
  [CHANNELS.personalMemoryRemember]: { botId: string; agent: AgentTarget; text: string; scope: PersonalMemoryScopeChoice }
  [CHANNELS.personalMemoryEdit]: { botId: string; agent: AgentTarget; candidateId: string; content: string; expectedRevision: number }
  [CHANNELS.personalMemoryConfirm]: { botId: string; agent: AgentTarget; candidateId: string; expectedRevision: number; use?: PersonalMemoryUse }
  [CHANNELS.personalMemoryForget]: { botId: string; agent: AgentTarget; candidateId: string; expectedRevision: number }
  [CHANNELS.personalMemoryDream]: { botId: string; agent: AgentTarget }
  [CHANNELS.attachChoose]: { scope: string }
  [CHANNELS.attachPaste]: { scope: string }
  [CHANNELS.attachDrop]: { scope: string; paths: string[] }
  [CHANNELS.attachRemove]: { handle: string }
  [CHANNELS.attachList]: { scope: string }
  [CHANNELS.attachPrivate]: { handle: string; private: boolean }
  [CHANNELS.attachClear]: { scope: string }
  [CHANNELS.attachSave]: { handle: string }
  [CHANNELS.attachSaveAll]: { handles: string[] }
  [CHANNELS.attachOpen]: { handle: string }
  [CHANNELS.attachRemoveFile]: { handle: string }

  [CHANNELS.qcaShellCatalog]: QcaRegionInput | undefined
  [CHANNELS.qcaShellAddConnection]: QcaConnectionAdd
  [CHANNELS.qcaShellWorkspaceConnections]: QcaIdentityConnectionTarget
  [CHANNELS.qcaShellConnectionHelp]: QcaConnectionHelpInput
  [CHANNELS.qcaShellAgentSettings]: { qcaBotId: string }
  [CHANNELS.qcaShellUpdateAgentSettings]: { qcaBotId: string; change: AgentSettingsMutation }
  [CHANNELS.qcaShellOpenCollaboration]: { qcaBotId: string; phase: "prepare" | "open" }
  [CHANNELS.qcaShellCreateEnvironment]: QcaEnvironmentCreate
  [CHANNELS.qcaShellCreateBot]: QcaBotCreate
  [CHANNELS.qcaShellSessions]: { qcaBotId: string }
  [CHANNELS.qcaShellSession]: { sessionId: string }
  [CHANNELS.qcaShellHistory]: { sessionId: string; after?: string }
  [CHANNELS.qcaShellSessionModels]: { qcaBotId: string } | { region: QcaRegion }
  [CHANNELS.qcaShellCreateSession]: { qcaBotId: string; title?: string; submission: string; modelOverride?: AgentSessionModelOverride }
  [CHANNELS.qcaShellSend]: { sessionId: string; text: string; submission: string }
  [CHANNELS.qcaShellConfirm]: { sessionId: string; toolUseId: string; decision: "allow" | "deny"; submission: string }
  [CHANNELS.qcaShellCancel]: { sessionId: string; submission: string }
  [CHANNELS.qcaShellAttach]: { sessionId: string; after?: string }
  [CHANNELS.qcaShellDetach]: { sessionId: string }
  [CHANNELS.qcaShellCredentialState]: { region: QcaRegion }
  [CHANNELS.qcaShellConnect]: { region: QcaRegion }
  [CHANNELS.qcaShellDisconnect]: { region: QcaRegion }
  [CHANNELS.qcaShellNotificationState]: undefined
  [CHANNELS.qcaShellRegisterNotifications]: undefined
  [CHANNELS.qcaShellUnregisterNotifications]: undefined

  [CHANNELS.a2aShellBots]: undefined
  [CHANNELS.a2aShellPmChat]: PmChatInput
  [CHANNELS.a2aShellPaste]: undefined
  [CHANNELS.a2aShellRemove]: { botId: string }
  [CHANNELS.a2aShellCard]: { botId: string }
  [CHANNELS.a2aPickFiles]: { botId: string }
  [CHANNELS.a2aShowFile]: A2aShowFile
  [CHANNELS.a2aSaveFiles]: A2aSaveFiles
  [CHANNELS.a2aShellRun]: A2aShellRunInput
  /** `after`: replay from this readSeq. `detach: true`: stop this run's stream for this window (the page stopped watching). */
  [CHANNELS.a2aShellEvents]: { botId: string; runId: string; after?: number; detach?: true }
  [CHANNELS.a2aShellCancel]: { botId: string; runId: string }
  [CHANNELS.a2aShellHistoryRead]: undefined
  [CHANNELS.a2aShellHistoryWrite]: { botId: string; snapshot: A2aBotHistorySnapshot }

}
export interface Responses {
  [CHANNELS.appStatus]: AppStatus
  [CHANNELS.fullscreenStatus]: boolean
  [CHANNELS.fullscreenExit]: undefined
  [CHANNELS.appPage]: { page: AppPage }
  [CHANNELS.pmLink]: import("../../vendor/pm-link/contracts.ts").Snapshot
  [CHANNELS.pmHub]: import("./pm-hub-types.ts").PmHubSnapshot
  [CHANNELS.pmHubChat]: PmChatSnapshot
  [CHANNELS.unreadReport]: undefined
  [CHANNELS.botsList]: BotView[]
  [CHANNELS.agentsList]: AgentView[]
  [CHANNELS.pzone]: PlazaView
  [CHANNELS.conversationsList]: ConversationView[]
  [CHANNELS.conversationsRuns]: TurnView[]
  [CHANNELS.runsStart]: RunStartView
  [CHANNELS.runsAttach]: null
  [CHANNELS.runsGet]: RunViewModel
  [CHANNELS.runsReply]: RunViewModel
  [CHANNELS.runsSteer]: "accepted" | "deferred" | "unsupported" | { previous: RunViewModel; run: RunViewModel }
  [CHANNELS.runsApprove]: RunViewModel
  [CHANNELS.runsCancel]: RunViewModel
  [CHANNELS.runsActivity]: RunActivityView
  [CHANNELS.runsMetrics]: RunMetricsView
  [CHANNELS.agentExchanges]: AgentExchangeView[]
  [CHANNELS.openExternal]: null
  [CHANNELS.sidecarRetry]: AppStatus
  [CHANNELS.sidecarRestart]: AppStatus
  [CHANNELS.botsAdd]: BotView
  [CHANNELS.qcaCatalog]: QcaCatalog & { region: QcaRegion }
  [CHANNELS.qcaCredential]: SecureOpenOutcome
  [CHANNELS.qcaSetup]: BotView
  [CHANNELS.botsRemove]: null
  [CHANNELS.botsRevokeCollab]: null
  [CHANNELS.peersList]: PeerConnectionsView
  [CHANNELS.peersSetPair]: null
  [CHANNELS.peersSetQcaHost]: null
  [CHANNELS.serversAdd]: BotView
  [CHANNELS.serversSetHome]: AppStatus
  [CHANNELS.serversStopResident]: AppStatus
  [CHANNELS.computersAccess]: AppStatus
  [CHANNELS.desktopToolsSet]: AppStatus
  [CHANNELS.computersChoose]: AppStatus
  [CHANNELS.computersForget]: AppStatus
  [CHANNELS.accountSignIn]: SecureOpenOutcome
  [CHANNELS.accountCodeSignIn]: AppStatus
  [CHANNELS.accountCode]: SignInCodeView
  [CHANNELS.accountCodeState]: SignInCodeState
  [CHANNELS.accountSignOut]: AppStatus
  [CHANNELS.accountMergePlan]: { agents: string[] }
  [CHANNELS.accountMerge]: AppStatus
  [CHANNELS.accountBackup]: AppStatus
  [CHANNELS.accountBackupNow]: AppStatus
  [CHANNELS.accountBringBack]: AppStatus
  [CHANNELS.backups]: UpgradeBackupsView
  [CHANNELS.backupsRestore]: UpgradeBackupsView
  [CHANNELS.backupsDelete]: UpgradeBackupsView
  [CHANNELS.accountHost]: AccountHostView
  [CHANNELS.accountHostOpen]: AccountHostView
  [CHANNELS.accountHostClose]: AccountHostView
  [CHANNELS.accountHostPassword]: SecureOpenOutcome
  [CHANNELS.botsTest]: BotTestResult
  [CHANNELS.a2aPublish]: A2aPublishOutcome
  [CHANNELS.cardsDetectClipboard]: { kind: "a2a" | "contact" | "group" | "pm" | "empty" | "unknown" }
  [CHANNELS.a2aShareRefresh]: A2aShareFrame | null
  [CHANNELS.a2aShareCopy]: null
  [CHANNELS.a2aShareSaveFile]: A2aShareSaveOutcome
  [CHANNELS.a2aShareCancel]: null
  [CHANNELS.a2aImport]: BotView
  [CHANNELS.a2aImportPreview]: A2aImportPreviewOutcome
  [CHANNELS.a2aImportConfirm]: A2aImportConfirmOutcome
  [CHANNELS.a2aImportCancel]: null
  [CHANNELS.a2aRefreshAgent]: AgentView
  [CHANNELS.a2aRemoveAgent]: null
  [CHANNELS.a2aInvitesList]: A2aInvitesOutcome
  [CHANNELS.a2aInvitesUpdate]: A2aInviteView
  [CHANNELS.a2aInvitesRevoke]: null
  [CHANNELS.a2aInboxList]: A2aInboxListOutcome
  [CHANNELS.a2aInboxGet]: A2aInboxExchangeView
  [CHANNELS.a2aInboundPolicyGet]: A2aInboundPolicyOutcome
  [CHANNELS.a2aInboundPolicySet]: A2aInboundPolicyView
  [CHANNELS.a2aMigrateLegacy]: A2aMigrateOutcome
  [CHANNELS.a2aGrantsList]: A2aGrantsOutcome
  [CHANNELS.a2aGrantsSet]: A2aGrantSaveOutcome
  [CHANNELS.settingsGet]: SettingsView
  [CHANNELS.checkForUpdates]: null
  [CHANNELS.updatesStatus]: ReleaseUpdateView
  [CHANNELS.updatesCheck]: ReleaseUpdateView
  [CHANNELS.updatesDownload]: ReleaseUpdateView
  [CHANNELS.updatesOpenPage]: null
  [CHANNELS.settingsUpdate]: SettingsView
  [CHANNELS.quickLoad]: QuickPrefs
  [CHANNELS.quickSave]: null
  [CHANNELS.quickClipboard]: { chars: number }
  [CHANNELS.quickHide]: null
  [CHANNELS.quickResize]: null
  [CHANNELS.quickOpen]: null
  [CHANNELS.quickShowMain]: null
  [CHANNELS.bundlesExport]: BundleExportOutcome
  [CHANNELS.bundlesImportPreview]: BundlePreviewOutcome
  [CHANNELS.bundlesImportConfirm]: BundleConfirmOutcome
  [CHANNELS.bundlesImportCancel]: null
  [CHANNELS.changesList]: ChangeView[]
  [CHANNELS.changesGet]: ChangeView
  [CHANNELS.changesDecide]: ChangeActionOutcome
  [CHANNELS.changesUndo]: ChangeActionOutcome
  [CHANNELS.standingList]: StandingListOutcome
  [CHANNELS.standingRevoke]: StandingListOutcome
  [CHANNELS.standingSetTtl]: StandingListOutcome
  [CHANNELS.agentsCreate]: NewAgentOutcome
  [CHANNELS.agentsDelete]: null
  [CHANNELS.agentsAttachSkills]: NewAgentOutcome
  [CHANNELS.agentsSetIcon]: null
  [CHANNELS.agentsSetModel]: AgentModelOutcome
  [CHANNELS.agentsSetEffort]: AgentEffortOutcome
  [CHANNELS.skillsList]: SkillsListOutcome
  [CHANNELS.skillsInspect]: SkillInspectOutcome
  [CHANNELS.skillsAgentList]: AgentSkillsOutcome
  [CHANNELS.skillsInstall]: SkillInstallOutcome
  [CHANNELS.skillsPickLocal]: SkillPickLocalOutcome
  [CHANNELS.skillsUpdate]: SkillInstallOutcome
  [CHANNELS.skillsRemove]: null
  [CHANNELS.skillsDetach]: null
  [CHANNELS.skillsRemoveFromAgent]: null
  [CHANNELS.skillsSourceHosts]: SkillSourceHostsOutcome
  [CHANNELS.skillsSetSourceHosts]: SkillSourceHostsOutcome
  [CHANNELS.mcpList]: McpListOutcome
  [CHANNELS.mcpTest]: McpTestOutcome
  [CHANNELS.mcpAdd]: McpAddOutcome
  [CHANNELS.mcpUpdate]: McpUpdateOutcome
  [CHANNELS.mcpRotateCredentials]: McpRotateCredentialsOutcome
  [CHANNELS.mcpRemove]: null
  [CHANNELS.mcpSetMounts]: McpMountResult
  [CHANNELS.marketplaceSearch]: MarketplaceSearchView
  [CHANNELS.marketplaceApply]: MarketplaceApplyView
  [CHANNELS.onboardingList]: OnboardingState
  [CHANNELS.onboardingSet]: OnboardingState
  [CHANNELS.modelsSpec]: ModelSpecOutcome
  [CHANNELS.modelsDiscover]: LocalModelChoice[]
  [CHANNELS.modelsDiscoverProvider]: ProviderDiscoveryOutcome
  [CHANNELS.modelsUseLocal]: ModelAddedView
  [CHANNELS.modelsAdd]: ModelAddOutcome
  [CHANNELS.modelsConnectTOne]: ModelAddOutcome
  [CHANNELS.modelsList]: ModelListOutcome
  [CHANNELS.modelsSetDefault]: DefaultModelOutcome
  [CHANNELS.providersList]: ProvidersListOutcome
  [CHANNELS.providersDiscover]: ProviderDiscoveryOutcome
  [CHANNELS.providersUpdate]: ProvidersListOutcome
  [CHANNELS.providersRotateKey]: ProviderRotateKeyOutcome
  [CHANNELS.providersRemove]: ProvidersListOutcome
  [CHANNELS.voiceList]: VoiceSettingsView
  [CHANNELS.voiceSave]: VoiceSaveOutcome
  [CHANNELS.voiceKey]: VoiceSaveOutcome
  [CHANNELS.voiceRemove]: VoiceSettingsView
  [CHANNELS.voiceDefault]: VoiceSettingsView
  [CHANNELS.voiceRefreshModels]: VoiceRefreshResult
  [CHANNELS.voiceStart]: VoiceStarted
  [CHANNELS.voiceAudio]: null
  [CHANNELS.voicePlayed]: null
  [CHANNELS.voiceAnswer]: null
  [CHANNELS.voiceStop]: null
  [CHANNELS.imagegenList]: ImagegenProvidersListOutcome
  [CHANNELS.imagegenAdd]: ImagegenKeyOutcome
  [CHANNELS.imagegenUpdate]: ImagegenProvidersListOutcome
  [CHANNELS.imagegenRotateKey]: ImagegenKeyOutcome
  [CHANNELS.imagegenRemove]: ImagegenProvidersListOutcome
  [CHANNELS.imagegenSetDefault]: ImagegenProvidersListOutcome
  [CHANNELS.schedulesList]: SchedulesListOutcome
  [CHANNELS.dingTalkDuties]: DutyResult
  [CHANNELS.dingTalkRobots]: RobotView[]
  [CHANNELS.dingTalkRobotChat]: RobotChatDetailView
  [CHANNELS.dingTalkRobotChatClear]: RobotChatDetailView
  [CHANNELS.twinDraftsList]: TwinDraftsListOutcome
  [CHANNELS.twinDraftsDecide]: TwinDraftViewModel
  [CHANNELS.schedule]: import("./model.ts").ScheduleDetailView | null
  [CHANNELS.watchesList]: WatchesListOutcome
  [CHANNELS.watchesCheck]: WatchViewModel
  [CHANNELS.watchesCancel]: WatchViewModel
  [CHANNELS.mcpOAuthStart]: McpOAuthStartOutcome
  [CHANNELS.mcpOAuthStatus]: McpOAuthStatusOutcome
  [CHANNELS.secureOpen]: SecureOpenOutcome
  /** Null when the request ended (answered, cancelled or expired) or there is none. */
  [CHANNELS.secureRequest]: SecureRequestView | null
  [CHANNELS.secureSubmit]: SecureSubmitOutcome
  [CHANNELS.secureCancel]: null
  [CHANNELS.secureChooseFile]: SecureChooseFileOutcome
  [CHANNELS.secureClearFile]: null
  [CHANNELS.imeAsset]: ImeAssetView

  [CHANNELS.groupsList]: GroupSummaryView[]
  [CHANNELS.groupsGet]: GroupDetailView
  [CHANNELS.groupsCreate]: GroupDetailView
  [CHANNELS.groupsUpdate]: GroupDetailView
  [CHANNELS.groupsDelete]: null
  [CHANNELS.groupsMembersAdd]: GroupDetailView
  [CHANNELS.groupsMembersRemove]: GroupDetailView
  [CHANNELS.groupsPost]: GroupPostView
  [CHANNELS.groupsHistory]: GroupHistoryView
  [CHANNELS.groupsRead]: GroupReadView
  [CHANNELS.groupsOpen]: null
  [CHANNELS.groupsClose]: null
  [CHANNELS.groupsQcaTargets]: QcaGroupTargetView[]
  [CHANNELS.groupsWaitingGet]: GroupWaitingView
  [CHANNELS.groupsWaitingDecide]: GroupWaitingView
  [CHANNELS.groupsWaitingReply]: GroupWaitingView
  [CHANNELS.groupsLinks]: GroupLinksView
  [CHANNELS.groupsMove]: GroupDetailView
  [CHANNELS.groupsTakeover]: GroupDetailView
  [CHANNELS.groupsWithdraw]: GroupDetailView
  [CHANNELS.groupsStop]: GroupStopView
  [CHANNELS.contactsList]: ContactsView
  [CHANNELS.contactsSync]: ContactsView
  [CHANNELS.contactsAccept]: ContactsView
  [CHANNELS.contactsDecline]: ContactsView
  [CHANNELS.contactsRemove]: ContactsView | { cancelled: true }
  [CHANNELS.contactsCardCreate]: ContactCardOutcome
  [CHANNELS.contactsCardCopy]: null
  [CHANNELS.contactsCardDiscard]: null
  [CHANNELS.contactsCards]: ContactCardsView
  [CHANNELS.contactsCardRevoke]: ContactCardsView
  [CHANNELS.contactsPreview]: ContactPreviewOutcome
  [CHANNELS.contactsConnect]: ContactsView
  [CHANNELS.contactsRequest]: ContactsView
  [CHANNELS.contactsOpenChat]: ContactChatOutcome
  [CHANNELS.contactsGrantsGet]: ContactGrantsView
  [CHANNELS.contactsGrantsSet]: ContactGrantsView
  [CHANNELS.contactsPeerAgents]: ContactPeerAgentView[]
  [CHANNELS.contactsPeerAsk]: ContactPeerAskOutcome
  [CHANNELS.contactsGroupInvite]: ContactGroupInviteRowView
  [CHANNELS.contactsGroupInvites]: ContactGroupInvitesView
  [CHANNELS.contactsGroupInviteAccept]: ContactGroupInviteAcceptOutcome
  [CHANNELS.contactsGroupInviteDecline]: ContactGroupInvitesView
  [CHANNELS.teamsList]: TeamsView
  [CHANNELS.teamsCreate]: TeamsView & { created: string }
  [CHANNELS.teamsLeave]: TeamsView | { cancelled: true }
  [CHANNELS.teamsCode]: TeamCodeInfo | null
  [CHANNELS.teamsCodeCopy]: TeamCodeCopied | { cancelled: true }
  [CHANNELS.teamsCodeRevoke]: (TeamsView & { removed: number }) | { cancelled: true }
  [CHANNELS.teamsRead]: TeamReadOutcome
  [CHANNELS.teamsDiscard]: null
  [CHANNELS.teamsJoin]: TeamsView & { joined: string }
  [CHANNELS.teamsSignIn]: SecureOpenOutcome
  [CHANNELS.teamsDisconnect]: TeamsView | { cancelled: true }
  [CHANNELS.teamsMemberRemove]: TeamsView | { cancelled: true }
  [CHANNELS.teamsRole]: TeamsView
  [CHANNELS.teamsBotOpen]: TeamsView
  [CHANNELS.teamsBotClose]: TeamsView
  [CHANNELS.teamsBotAsk]: ContactPeerAskOutcome
  [CHANNELS.friendsList]: FriendsView
  [CHANNELS.friendsAsk]: FriendAsked
  [CHANNELS.friendsAddressCopy]: null
  [CHANNELS.friendsAccept]: FriendAsked
  [CHANNELS.friendsRemove]: FriendsView
  [CHANNELS.friendsBlock]: FriendsView
  [CHANNELS.groupsInvite]: InviteOutcome
  [CHANNELS.groupsInviteCopy]: null
  [CHANNELS.groupsInviteDiscard]: null
  [CHANNELS.groupsInvitations]: InvitationsView
  [CHANNELS.groupsInvitationRevoke]: InvitationsView
  [CHANNELS.groupsJoinPreview]: JoinPreviewOutcome
  [CHANNELS.groupsJoinAccept]: JoinResult
  [CHANNELS.groupsJoinDecline]: null
  [CHANNELS.groupsPeople]: GroupPersonView[]
  [CHANNELS.groupsPeopleRole]: GroupPersonView[]
  [CHANNELS.groupsPeopleRemove]: { people: GroupPersonView[]; note: string }
  [CHANNELS.groupsLeave]: { state: "left" | "pending" }
  [CHANNELS.groupsMyAgentsAdd]: { state: "added" | "pending"; people: GroupPersonView[] }
  [CHANNELS.groupsMyAgentsRemove]: { state: "removed" | "pending"; people: GroupPersonView[] }
  [CHANNELS.groupsControlsGet]: AgentControlsState
  [CHANNELS.groupsControlsSet]: AgentControlsState
  [CHANNELS.groupsDraftsList]: GroupDraftView[]
  [CHANNELS.groupsDraftsDecide]: { state: "approved" | "rejected" }
  [CHANNELS.groupsDraftsHeld]: Record<string, number>
  [CHANNELS.groupsPinsDecide]: GroupDetailView
  [CHANNELS.groupsPinsRemove]: GroupDetailView
  [CHANNELS.groupsMemoryGet]: GroupMemoryOverview
  [CHANNELS.groupsMemorySet]: GroupMemoryOverview
  [CHANNELS.groupsMemoryForget]: ForgetView
  /** `null`: the Agent's Dream has not looked at a group (no report with group sections). */
  [CHANNELS.dreamReportGet]: DreamReportView | null
  [CHANNELS.dreamReportDecide]: DreamDecisionView
  [CHANNELS.memoryShareableSet]: { entryId: string; shareable: string | null }
  [CHANNELS.personalMemoryList]: PersonalMemoryListView
  [CHANNELS.personalMemoryRemember]: PersonalMemoryMutationView
  [CHANNELS.personalMemoryEdit]: PersonalMemoryMutationView
  [CHANNELS.personalMemoryConfirm]: PersonalMemoryMutationView
  [CHANNELS.personalMemoryForget]: PersonalMemoryMutationView
  [CHANNELS.personalMemoryDream]: PersonalMemoryDreamView
  [CHANNELS.attachChoose]: StageResultView
  [CHANNELS.attachPaste]: StageResultView
  [CHANNELS.attachDrop]: StageResultView
  [CHANNELS.attachRemove]: null
  [CHANNELS.attachList]: StagedView[]
  [CHANNELS.attachPrivate]: StagedView
  [CHANNELS.attachClear]: null
  [CHANNELS.attachSave]: { status: "saved"; name: string } | { status: "cancelled" }
  [CHANNELS.attachSaveAll]: { status: "saved"; name: string } | { status: "cancelled" }
  [CHANNELS.attachOpen]: { status: "opened"; name: string } | { status: "cancelled" }
  [CHANNELS.attachRemoveFile]: { state: "removed" | "pending"; note: string }

  [CHANNELS.qcaShellCatalog]: QcaCatalogView
  [CHANNELS.qcaShellAddConnection]: SecureOpenOutcome
  [CHANNELS.qcaShellWorkspaceConnections]: AgentSettingsSection
  [CHANNELS.qcaShellConnectionHelp]: null
  [CHANNELS.qcaShellAgentSettings]: AgentSettingsView
  [CHANNELS.qcaShellUpdateAgentSettings]: AgentSettingsView
  [CHANNELS.qcaShellOpenCollaboration]: null
  [CHANNELS.qcaShellCreateEnvironment]: QcaEnvironmentView
  [CHANNELS.qcaShellCreateBot]: QcaBot
  [CHANNELS.qcaShellSessions]: QcaSession[]
  [CHANNELS.qcaShellSession]: QcaSession
  [CHANNELS.qcaShellHistory]: QcaHistory
  [CHANNELS.qcaShellSessionModels]: AgentModelOption[]
  [CHANNELS.qcaShellCreateSession]: QcaSession
  [CHANNELS.qcaShellSend]: QcaSession
  [CHANNELS.qcaShellConfirm]: QcaSession
  [CHANNELS.qcaShellCancel]: QcaSession
  [CHANNELS.qcaShellAttach]: null
  [CHANNELS.qcaShellDetach]: null
  [CHANNELS.qcaShellCredentialState]: QcaCredentialState
  [CHANNELS.qcaShellConnect]: QcaCredentialState
  [CHANNELS.qcaShellDisconnect]: QcaCredentialState
  [CHANNELS.qcaShellNotificationState]: QcaNotificationState
  [CHANNELS.qcaShellRegisterNotifications]: QcaNotificationState
  [CHANNELS.qcaShellUnregisterNotifications]: QcaNotificationState

  [CHANNELS.a2aShellBots]: A2aBot[]
  [CHANNELS.a2aShellPmChat]: PmChatSnapshot
  [CHANNELS.a2aShellPaste]: AgentImportOutcome
  [CHANNELS.a2aShellRemove]: null
  [CHANNELS.a2aShellCard]: A2aCardView
  [CHANNELS.a2aPickFiles]: A2aPickedFile[]
  [CHANNELS.a2aShowFile]: null
  [CHANNELS.a2aSaveFiles]: null
  [CHANNELS.a2aShellRun]: RunView | ConversationHistory | A2aRecentRun[]
  [CHANNELS.a2aShellEvents]: null
  [CHANNELS.a2aShellCancel]: RunView
  [CHANNELS.a2aShellHistoryRead]: A2aHistoryMap
  [CHANNELS.a2aShellHistoryWrite]: null

}

// ---------------------------------------------------------------- surfaces

/** The pages of the app. A channel is served only to the surfaces listed for it: the quick-ask window cannot add bots or change settings, and only the secure-input window can submit a secret. */
export type Surface = "main" | "quick" | "secure" | "qca"
/** The main window's two pages: the QCA workspace (the default surface) and the complete local VoxLoom app ("local"). */
export type AppPage = "qca" | "local"
const BOTH: readonly Surface[] = ["main", "quick"]
const MAIN: readonly Surface[] = ["main"]
const QUICK: readonly Surface[] = ["quick"]
const SECURE: readonly Surface[] = ["secure"]
/** The two pages the main window can show. The QCA workspace gets the QCA shell and the page switch, never the management channels. */
const WORKSPACE: readonly Surface[] = ["main", "qca"]
export const CHANNEL_SURFACES: { [C in InvokeChannel]: readonly Surface[] } = {
  [CHANNELS.pmLink]: MAIN,
  [CHANNELS.pmHub]: MAIN,
  [CHANNELS.pmHubChat]: MAIN,
  [CHANNELS.a2aPublish]: MAIN, [CHANNELS.cardsDetectClipboard]: MAIN, [CHANNELS.a2aShareRefresh]: MAIN, [CHANNELS.a2aShareCopy]: MAIN, [CHANNELS.a2aShareSaveFile]: MAIN, [CHANNELS.a2aShareCancel]: MAIN,
  [CHANNELS.a2aImport]: MAIN, [CHANNELS.a2aImportPreview]: MAIN, [CHANNELS.a2aImportConfirm]: MAIN, [CHANNELS.a2aImportCancel]: MAIN,
  [CHANNELS.a2aRefreshAgent]: MAIN, [CHANNELS.a2aRemoveAgent]: MAIN, [CHANNELS.a2aInvitesList]: MAIN, [CHANNELS.a2aInvitesUpdate]: MAIN, [CHANNELS.a2aInvitesRevoke]: MAIN, [CHANNELS.a2aInboxList]: MAIN, [CHANNELS.a2aInboxGet]: MAIN, [CHANNELS.a2aInboundPolicyGet]: MAIN, [CHANNELS.a2aInboundPolicySet]: MAIN, [CHANNELS.a2aMigrateLegacy]: MAIN, [CHANNELS.a2aGrantsList]: MAIN, [CHANNELS.a2aGrantsSet]: MAIN,
  [CHANNELS.appStatus]: BOTH, [CHANNELS.appPage]: WORKSPACE, [CHANNELS.unreadReport]: MAIN, [CHANNELS.botsList]: BOTH, [CHANNELS.agentsList]: BOTH, [CHANNELS.pzone]: MAIN, [CHANNELS.conversationsList]: BOTH, [CHANNELS.conversationsRuns]: BOTH,
  [CHANNELS.fullscreenStatus]: WORKSPACE, [CHANNELS.fullscreenExit]: WORKSPACE,
  [CHANNELS.runsStart]: BOTH, [CHANNELS.runsAttach]: BOTH, [CHANNELS.runsGet]: BOTH, [CHANNELS.runsReply]: BOTH, [CHANNELS.runsApprove]: MAIN,
  [CHANNELS.runsSteer]: MAIN,
  // What a run did (thinking, tools, calls to other Agents) is drawn by the chat window only.
  [CHANNELS.runsActivity]: MAIN, [CHANNELS.runsMetrics]: MAIN, [CHANNELS.agentExchanges]: MAIN,
  [CHANNELS.runsCancel]: BOTH, [CHANNELS.openExternal]: BOTH, [CHANNELS.sidecarRetry]: MAIN, [CHANNELS.sidecarRestart]: MAIN,
  [CHANNELS.qcaCatalog]: MAIN, [CHANNELS.qcaSetup]: MAIN, [CHANNELS.qcaCredential]: MAIN,
  [CHANNELS.peersList]: MAIN, [CHANNELS.peersSetPair]: MAIN, [CHANNELS.peersSetQcaHost]: MAIN,
  [CHANNELS.botsAdd]: MAIN, [CHANNELS.botsRemove]: MAIN, [CHANNELS.botsRevokeCollab]: MAIN, [CHANNELS.serversAdd]: MAIN, [CHANNELS.serversSetHome]: MAIN, [CHANNELS.serversStopResident]: MAIN, [CHANNELS.computersAccess]: MAIN, [CHANNELS.desktopToolsSet]: MAIN, [CHANNELS.computersChoose]: MAIN, [CHANNELS.computersForget]: MAIN, [CHANNELS.accountSignIn]: MAIN, [CHANNELS.accountCodeSignIn]: MAIN, [CHANNELS.accountCode]: MAIN, [CHANNELS.accountCodeState]: MAIN, [CHANNELS.accountSignOut]: MAIN, [CHANNELS.accountMergePlan]: MAIN, [CHANNELS.accountMerge]: MAIN, [CHANNELS.accountBackup]: MAIN, [CHANNELS.accountBackupNow]: MAIN, [CHANNELS.accountBringBack]: MAIN, [CHANNELS.backups]: MAIN, [CHANNELS.backupsRestore]: MAIN, [CHANNELS.backupsDelete]: MAIN, [CHANNELS.accountHost]: MAIN, [CHANNELS.accountHostOpen]: MAIN, [CHANNELS.accountHostClose]: MAIN, [CHANNELS.accountHostPassword]: MAIN, [CHANNELS.botsTest]: MAIN, [CHANNELS.settingsGet]: MAIN, [CHANNELS.settingsUpdate]: MAIN,
  [CHANNELS.checkForUpdates]: MAIN,
  [CHANNELS.updatesStatus]: MAIN,
  [CHANNELS.updatesCheck]: MAIN,
  [CHANNELS.updatesDownload]: MAIN,
  [CHANNELS.updatesOpenPage]: MAIN,
  [CHANNELS.quickLoad]: QUICK, [CHANNELS.quickSave]: QUICK, [CHANNELS.quickClipboard]: QUICK, [CHANNELS.quickHide]: QUICK, [CHANNELS.quickResize]: QUICK, [CHANNELS.quickOpen]: QUICK, [CHANNELS.quickShowMain]: QUICK,
  // Files are read and written in the main process through native dialogs, for the chat window only.
  [CHANNELS.bundlesExport]: MAIN, [CHANNELS.bundlesImportPreview]: MAIN, [CHANNELS.bundlesImportConfirm]: MAIN, [CHANNELS.bundlesImportCancel]: MAIN,
  // Configuration Changes are listed, decided and undone in the chat window only: the quick-ask window never asks for management, so it has none to show and no way to decide one.
  [CHANNELS.changesList]: MAIN, [CHANNELS.changesGet]: MAIN, [CHANNELS.changesDecide]: MAIN, [CHANNELS.changesUndo]: MAIN,
  // Standing approvals are managed in the chat window's Settings only.
  [CHANNELS.standingList]: MAIN, [CHANNELS.standingRevoke]: MAIN, [CHANNELS.standingSetTtl]: MAIN,
  // Creating an Agent and its setup mode belong to the chat window: the quick-ask window can neither create Agents nor attach skills.
  [CHANNELS.marketplaceSearch]: WORKSPACE, [CHANNELS.marketplaceApply]: WORKSPACE,
  [CHANNELS.agentsCreate]: MAIN, [CHANNELS.agentsDelete]: MAIN, [CHANNELS.agentsAttachSkills]: MAIN, [CHANNELS.agentsSetIcon]: MAIN, [CHANNELS.agentsSetModel]: MAIN, [CHANNELS.agentsSetEffort]: MAIN, [CHANNELS.skillsList]: MAIN,
  [CHANNELS.skillsInspect]: MAIN, [CHANNELS.skillsAgentList]: MAIN, [CHANNELS.skillsInstall]: MAIN, [CHANNELS.skillsPickLocal]: MAIN, [CHANNELS.skillsUpdate]: MAIN, [CHANNELS.skillsRemove]: MAIN, [CHANNELS.skillsDetach]: MAIN, [CHANNELS.skillsRemoveFromAgent]: MAIN, [CHANNELS.skillsSourceHosts]: MAIN, [CHANNELS.skillsSetSourceHosts]: MAIN,
  [CHANNELS.mcpList]: MAIN, [CHANNELS.mcpTest]: MAIN, [CHANNELS.mcpAdd]: MAIN, [CHANNELS.mcpUpdate]: MAIN, [CHANNELS.mcpRotateCredentials]: MAIN, [CHANNELS.mcpRemove]: MAIN, [CHANNELS.mcpSetMounts]: MAIN,
  [CHANNELS.onboardingList]: MAIN, [CHANNELS.onboardingSet]: MAIN,
  // Add a model and the request to open the secure window belong to the chat window. The secure window reads its one request, submits and cancels, and nothing
  // else; the chat and quick-ask windows have no way to read a request or to submit (a secret never goes through them).
  [CHANNELS.modelsSpec]: MAIN, [CHANNELS.modelsAdd]: MAIN, [CHANNELS.modelsList]: MAIN, [CHANNELS.modelsSetDefault]: MAIN, [CHANNELS.secureOpen]: MAIN,
  [CHANNELS.providersList]: MAIN, [CHANNELS.providersDiscover]: MAIN, [CHANNELS.providersUpdate]: MAIN, [CHANNELS.providersRotateKey]: MAIN, [CHANNELS.providersRemove]: MAIN, [CHANNELS.imagegenList]: MAIN, [CHANNELS.imagegenAdd]: MAIN, [CHANNELS.imagegenUpdate]: MAIN, [CHANNELS.imagegenRotateKey]: MAIN, [CHANNELS.imagegenRemove]: MAIN, [CHANNELS.imagegenSetDefault]: MAIN, [CHANNELS.schedulesList]: MAIN,
  [CHANNELS.schedule]: MAIN, [CHANNELS.dingTalkDuties]: MAIN, [CHANNELS.dingTalkRobots]: MAIN, [CHANNELS.dingTalkRobotChat]: MAIN, [CHANNELS.dingTalkRobotChatClear]: MAIN, [CHANNELS.twinDraftsList]: MAIN, [CHANNELS.twinDraftsDecide]: MAIN,
  [CHANNELS.watchesList]: MAIN, [CHANNELS.watchesCheck]: MAIN, [CHANNELS.watchesCancel]: MAIN,
  [CHANNELS.mcpOAuthStart]: MAIN, [CHANNELS.mcpOAuthStatus]: MAIN,
  [CHANNELS.modelsDiscover]: MAIN, [CHANNELS.modelsDiscoverProvider]: MAIN, [CHANNELS.modelsUseLocal]: MAIN,
  [CHANNELS.modelsConnectTOne]: MAIN,
  [CHANNELS.secureRequest]: SECURE, [CHANNELS.secureSubmit]: SECURE, [CHANNELS.secureCancel]: SECURE,
  // A credential file is chosen in a native dialog and read by the main process; only this window can ask for it, and the page gets a name and a size back.
  [CHANNELS.secureChooseFile]: SECURE, [CHANNELS.secureClearFile]: SECURE,
  // The microphone and the realtime model belong to a conversation of the chat window.
  [CHANNELS.voiceList]: MAIN, [CHANNELS.voiceSave]: MAIN, [CHANNELS.voiceKey]: MAIN, [CHANNELS.voiceRemove]: MAIN, [CHANNELS.voiceDefault]: MAIN, [CHANNELS.voiceRefreshModels]: MAIN, [CHANNELS.voiceStart]: MAIN, [CHANNELS.voiceAudio]: MAIN, [CHANNELS.voicePlayed]: MAIN, [CHANNELS.voiceAnswer]: MAIN, [CHANNELS.voiceStop]: MAIN,
  // The built-in input method is not a management surface: every page that types gets its assets, the secure window does not.
  [CHANNELS.imeAsset]: ["main", "quick", "qca"],

  // Group chat belongs to the chat window: the quick-ask window is one Agent's own conversation and neither reads nor posts to a group.
  [CHANNELS.groupsList]: MAIN, [CHANNELS.groupsGet]: MAIN, [CHANNELS.groupsCreate]: MAIN, [CHANNELS.groupsUpdate]: MAIN, [CHANNELS.groupsDelete]: MAIN,
  [CHANNELS.groupsMembersAdd]: MAIN, [CHANNELS.groupsMembersRemove]: MAIN, [CHANNELS.groupsPost]: MAIN, [CHANNELS.groupsHistory]: MAIN, [CHANNELS.groupsRead]: MAIN,
  [CHANNELS.groupsOpen]: MAIN, [CHANNELS.groupsClose]: MAIN,
  [CHANNELS.groupsQcaTargets]: MAIN, [CHANNELS.groupsWaitingGet]: MAIN, [CHANNELS.groupsWaitingDecide]: MAIN, [CHANNELS.groupsWaitingReply]: MAIN,
  [CHANNELS.groupsLinks]: MAIN, [CHANNELS.groupsMove]: MAIN, [CHANNELS.groupsTakeover]: MAIN, [CHANNELS.groupsWithdraw]: MAIN, [CHANNELS.groupsStop]: MAIN,
  // Contacts: the chat window's. A contact card never reaches any page; quick ask has none of this.
  [CHANNELS.contactsList]: MAIN, [CHANNELS.contactsSync]: MAIN, [CHANNELS.contactsAccept]: MAIN, [CHANNELS.contactsDecline]: MAIN, [CHANNELS.contactsRemove]: MAIN,
  [CHANNELS.contactsCardCreate]: MAIN, [CHANNELS.contactsCardCopy]: MAIN, [CHANNELS.contactsCardDiscard]: MAIN, [CHANNELS.contactsCards]: MAIN, [CHANNELS.contactsCardRevoke]: MAIN,
  [CHANNELS.contactsPreview]: MAIN, [CHANNELS.contactsConnect]: MAIN, [CHANNELS.contactsRequest]: MAIN,
  [CHANNELS.contactsOpenChat]: MAIN, [CHANNELS.contactsGrantsGet]: MAIN, [CHANNELS.contactsGrantsSet]: MAIN,
  [CHANNELS.contactsPeerAgents]: MAIN, [CHANNELS.contactsPeerAsk]: MAIN,
  [CHANNELS.contactsGroupInvite]: MAIN, [CHANNELS.contactsGroupInvites]: MAIN, [CHANNELS.contactsGroupInviteAccept]: MAIN, [CHANNELS.contactsGroupInviteDecline]: MAIN,
  [CHANNELS.teamsList]: MAIN, [CHANNELS.teamsCreate]: MAIN, [CHANNELS.teamsLeave]: MAIN, [CHANNELS.teamsCode]: MAIN, [CHANNELS.teamsCodeCopy]: MAIN, [CHANNELS.teamsCodeRevoke]: MAIN, [CHANNELS.teamsRead]: MAIN, [CHANNELS.teamsDiscard]: MAIN, [CHANNELS.teamsJoin]: MAIN, [CHANNELS.teamsSignIn]: MAIN, [CHANNELS.teamsDisconnect]: MAIN, [CHANNELS.teamsMemberRemove]: MAIN, [CHANNELS.teamsRole]: MAIN, [CHANNELS.teamsBotOpen]: MAIN, [CHANNELS.teamsBotClose]: MAIN, [CHANNELS.teamsBotAsk]: MAIN,
  [CHANNELS.friendsList]: MAIN, [CHANNELS.friendsAsk]: MAIN, [CHANNELS.friendsAddressCopy]: MAIN, [CHANNELS.friendsAccept]: MAIN, [CHANNELS.friendsRemove]: MAIN, [CHANNELS.friendsBlock]: MAIN,
  // Groups with other people: the chat window's. The invitation code never reaches any page; quick ask has none of this.
  [CHANNELS.groupsInvite]: MAIN, [CHANNELS.groupsInviteCopy]: MAIN, [CHANNELS.groupsInviteDiscard]: MAIN, [CHANNELS.groupsInvitations]: MAIN, [CHANNELS.groupsInvitationRevoke]: MAIN,
  [CHANNELS.groupsJoinPreview]: MAIN, [CHANNELS.groupsJoinAccept]: MAIN, [CHANNELS.groupsJoinDecline]: MAIN,
  [CHANNELS.groupsPeople]: MAIN, [CHANNELS.groupsPeopleRole]: MAIN, [CHANNELS.groupsPeopleRemove]: MAIN, [CHANNELS.groupsLeave]: MAIN, [CHANNELS.groupsMyAgentsAdd]: MAIN, [CHANNELS.groupsMyAgentsRemove]: MAIN,
  [CHANNELS.groupsControlsGet]: MAIN, [CHANNELS.groupsControlsSet]: MAIN, [CHANNELS.groupsDraftsList]: MAIN, [CHANNELS.groupsDraftsDecide]: MAIN, [CHANNELS.groupsDraftsHeld]: MAIN,
  // Group memory: the chat window's, like the group itself; the quick-ask window never reads or decides what an Agent keeps from groups.
  [CHANNELS.groupsPinsDecide]: MAIN, [CHANNELS.groupsPinsRemove]: MAIN, [CHANNELS.groupsMemoryGet]: MAIN, [CHANNELS.groupsMemorySet]: MAIN, [CHANNELS.groupsMemoryForget]: MAIN,
  [CHANNELS.dreamReportGet]: MAIN, [CHANNELS.dreamReportDecide]: MAIN, [CHANNELS.memoryShareableSet]: MAIN,
  // Personal memory management belongs strictly to the chat window.
  [CHANNELS.personalMemoryList]: MAIN, [CHANNELS.personalMemoryRemember]: MAIN, [CHANNELS.personalMemoryEdit]: MAIN, [CHANNELS.personalMemoryConfirm]: MAIN, [CHANNELS.personalMemoryForget]: MAIN, [CHANNELS.personalMemoryDream]: MAIN,
  // Files and pictures: the chat window's. Quick ask never attaches, stages, saves or opens a file.
  [CHANNELS.attachChoose]: MAIN, [CHANNELS.attachPaste]: MAIN, [CHANNELS.attachDrop]: MAIN, [CHANNELS.attachRemove]: MAIN, [CHANNELS.attachList]: MAIN, [CHANNELS.attachPrivate]: MAIN,
  [CHANNELS.attachClear]: MAIN, [CHANNELS.attachSave]: MAIN, [CHANNELS.attachSaveAll]: MAIN, [CHANNELS.attachOpen]: MAIN, [CHANNELS.attachRemoveFile]: MAIN,

  // The QCA shell belongs to the main window's two pages (the QCA workspace and the local app): credentials, sessions and streams never reach the quick-ask or secure windows.
  [CHANNELS.qcaShellOpenCollaboration]: ["qca"],
  [CHANNELS.qcaShellAgentSettings]: WORKSPACE, [CHANNELS.qcaShellUpdateAgentSettings]: WORKSPACE,
  [CHANNELS.qcaShellAddConnection]: ["qca"],
  [CHANNELS.qcaShellWorkspaceConnections]: ["qca"],
  [CHANNELS.qcaShellConnectionHelp]: ["qca"],
  [CHANNELS.qcaShellCatalog]: WORKSPACE, [CHANNELS.qcaShellCreateEnvironment]: WORKSPACE, [CHANNELS.qcaShellCreateBot]: WORKSPACE, [CHANNELS.qcaShellSessions]: WORKSPACE, [CHANNELS.qcaShellSession]: WORKSPACE,
  [CHANNELS.qcaShellHistory]: WORKSPACE, [CHANNELS.qcaShellSessionModels]: WORKSPACE, [CHANNELS.qcaShellCreateSession]: WORKSPACE, [CHANNELS.qcaShellSend]: WORKSPACE, [CHANNELS.qcaShellConfirm]: WORKSPACE,
  [CHANNELS.qcaShellCancel]: WORKSPACE, [CHANNELS.qcaShellAttach]: WORKSPACE, [CHANNELS.qcaShellDetach]: WORKSPACE, [CHANNELS.qcaShellCredentialState]: WORKSPACE,
  [CHANNELS.qcaShellConnect]: WORKSPACE, [CHANNELS.qcaShellDisconnect]: WORKSPACE, [CHANNELS.qcaShellNotificationState]: WORKSPACE,
  [CHANNELS.qcaShellRegisterNotifications]: WORKSPACE, [CHANNELS.qcaShellUnregisterNotifications]: WORKSPACE,

  // The A2A shell belongs to the main window's two pages (the shared workspace and the local app): the quick-ask and
  // secure windows never import a peer, drive its runs or read its streams. The key and pin stay in the main process.
  [CHANNELS.a2aShellPmChat]: ["qca"],
  [CHANNELS.a2aShellBots]: WORKSPACE, [CHANNELS.a2aShellPaste]: WORKSPACE, [CHANNELS.a2aShellRemove]: WORKSPACE,
  [CHANNELS.a2aPickFiles]: WORKSPACE, [CHANNELS.a2aShowFile]: WORKSPACE, [CHANNELS.a2aSaveFiles]: WORKSPACE,
  [CHANNELS.a2aShellRun]: WORKSPACE, [CHANNELS.a2aShellEvents]: WORKSPACE, [CHANNELS.a2aShellCancel]: WORKSPACE, [CHANNELS.a2aShellCard]: WORKSPACE,
  [CHANNELS.a2aShellHistoryRead]: WORKSPACE, [CHANNELS.a2aShellHistoryWrite]: WORKSPACE,

}

// ---------------------------------------------------------------- validators

type Rec = Record<string, unknown>

function qcaModelChoice(raw: unknown, field: string): AgentSessionModelOverride | undefined {
  if (raw === undefined) return undefined
  const choice = record(raw, field, ["model", "effort"])
  return {
    model: pattern(choice.model, "model", QCA_SETTINGS_MODEL_ID),
    ...(choice.effort === undefined ? {} : { effort: pattern(choice.effort, "effort", QCA_SETTINGS_EFFORT_ID) }),
  }
}

function record(raw: unknown, what: string, keys: readonly string[]): Rec {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new IpcValidationError(`${what}: an object is required`)
  const unknown = Object.keys(raw).filter((key) => !keys.includes(key))
  if (unknown.length > 0) throw new IpcValidationError(`${what}: unexpected field ${unknown[0]}`)
  return raw as Rec
}

function text(value: unknown, field: string, max: number, options: { empty?: boolean } = {}): string {
  if (typeof value !== "string") throw new IpcValidationError(`${field} must be a string`)
  if (value.length > max) throw new IpcValidationError(`${field} is too long (at most ${max} characters)`)
  if (options.empty !== true && value.trim() === "") throw new IpcValidationError(`${field} must not be empty`)
  return value
}

function pattern(value: unknown, field: string, regex: RegExp): string {
  if (typeof value !== "string" || !regex.test(value)) throw new IpcValidationError(`${field} is not a valid id`)
  return value
}

const opaque = (value: unknown, field: string): string => pattern(value, field, OPAQUE_ID)

function revision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new IpcValidationError("expectedRevision must be a non-negative integer")
  return value
}

/** No payload, or `{ botId }`. */
const optionalBot = (what: string) => (raw: unknown): { botId?: string } => {
  if (raw === undefined || raw === null) return {}
  const r = record(raw, what, ["botId"])
  return r.botId === undefined ? {} : { botId: opaque(r.botId, "botId") }
}

const oneLine = (value: unknown, field: string, max: number): string => {
  const out = text(value, field, max, { empty: true }).trim()
  if (/[\u0000-\u001f\u007f]/u.test(out)) throw new IpcValidationError(`${field} must be one line of text`)
  return out
}
const teamOf = (r: Record<string, unknown>): { botId: string; teamId: string } => ({ botId: opaque(r.botId, "botId"), teamId: pattern(r.teamId, "teamId", TEAM_ID) })
const friendRequestOf = (r: Record<string, unknown>): { botId: string; requestId: string } => ({ botId: opaque(r.botId, "botId"), requestId: pattern(r.requestId, "requestId", FRIEND_REQUEST_ID) })
const friendName = (value: unknown): string => { const name = oneLine(value, "username", FRIEND_NAME_MAX); if (name === "") throw new IpcValidationError("请填写用户名。"); return name }
const teamAgent = (value: unknown): AgentTarget => {
  const r = record(value, "agent", ["ownerAccountId", "agentId"])
  return { ownerAccountId: opaque(r.ownerAccountId, "ownerAccountId"), agentId: opaque(r.agentId, "agentId") }
}
const accountOrigin = (value: unknown): string => {
  const origin = parseAccountServer(value)
  if (origin === null) throw new IpcValidationError(ACCOUNT_SERVER_HINT)
  return origin
}
function nothing(raw: unknown): undefined {
  if (raw !== undefined && raw !== null) throw new IpcValidationError("this call takes no arguments")
  return undefined
}

/** http and https only, no credentials in the URL: the single kind of link the app hands to the system browser. */
export function parseExternalUrl(raw: unknown): string {
  const value = text(raw, "url", LIMITS.url)
  let url: URL
  try { url = new URL(value) } catch { throw new IpcValidationError("url is not a valid URL") }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new IpcValidationError("only http and https links can be opened")
  if (url.username !== "" || url.password !== "") throw new IpcValidationError("links with credentials are not opened")
  return url.href
}

/** A model id as VoxLoom names it (1 to 200 characters, one printable line). Whether the server has it is checked in the main process. */
function modelId(value: unknown): string {
  const id = text(value, "model", 200)
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/u.test(id)) throw new IpcValidationError("model must be a single line of text")
  return id
}

/** A thinking effort: one of the known levels, `auto`, or null (the model's default). Whether the model offers it is checked in the main process. */
function thinkingEffort(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== "string" || (value !== "auto" && !(THINKING_EFFORT_LEVELS as readonly string[]).includes(value))) {
    throw new IpcValidationError("effort must be a known level, auto, or null for the model default")
  }
  return value
}

/** A bot's display name: one printable line. */
function botName(value: unknown): string {
  const name = text(value, "name", LIMITS.botName).trim()
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/u.test(name)) throw new IpcValidationError("name must be a single line of text")
  return name
}

function agentUrl(value: unknown): string {
  const checked = checkAgentUrl(value)
  if (!checked.ok) throw new IpcValidationError(checked.message)
  return checked.url
}

/** An optional key: trimmed; an empty string means no key. Never echoed in an error. */
function optionalKey(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string") throw new IpcValidationError("key must be a string")
  if (value.length > LIMITS.key) throw new IpcValidationError(`key is too long (at most ${LIMITS.key} characters)`)
  const trimmed = value.trim()
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/u.test(trimmed)) throw new IpcValidationError("key must not contain line breaks or control characters")
  return trimmed === "" ? undefined : trimmed
}

function pathOrNull(value: unknown, field: string, options: { absolute: boolean }): string | null {
  if (value === null) return null
  const v = text(value, field, LIMITS.path, { empty: true }).trim()
  if (v === "") return null
  if (v.includes("\0")) throw new IpcValidationError(`${field} must not contain a NUL character`)
  if (options.absolute && !/^(\/|[A-Za-z]:[\\/])/u.test(v)) throw new IpcValidationError(`${field} must be an absolute path`)
  return v
}

function quickPrefs(raw: unknown): QuickPrefs {
  const r = record(raw, "quick.save", ["selection", "conversations"])
  let selection: QuickPrefs["selection"] = null
  if (r.selection !== null) {
    const s = record(r.selection, "selection", ["botId", "agentRef"])
    selection = { botId: opaque(s.botId, "botId"), agentRef: pattern(s.agentRef, "agentRef", AGENT_REF) }
  }
  if (typeof r.conversations !== "object" || r.conversations === null || Array.isArray(r.conversations)) throw new IpcValidationError("conversations: an object is required")
  const entries = Object.entries(r.conversations as Rec)
  if (entries.length > LIMITS.quickEntries) throw new IpcValidationError("conversations: too many entries")
  const conversations: Record<string, string> = {}
  for (const [key, id] of entries) {
    if (key.length > 400) throw new IpcValidationError("conversations: a key is too long")
    conversations[key] = pattern(id, "conversation", CONVERSATION_ID)
  }
  return { selection, conversations }
}

/** The skill names a dialog sends: distinct, bounded, printable tokens. */
function skillNames(value: unknown): string[] {
  if (!Array.isArray(value)) throw new IpcValidationError("skills must be a list of names")
  if (value.length > MAX_SKILLS) throw new IpcValidationError(`skills: at most ${MAX_SKILLS} names`)
  const names = value.map((name) => pattern(name, "skill", SKILL_NAME))
  if (new Set(names).size !== names.length) throw new IpcValidationError("skills must not repeat a name")
  return names
}

const bundleHandle = (value: unknown): string => pattern(value, "handle", BUNDLE_HANDLE)

/** A region the call cannot do without (credentialState, connect, disconnect). */
function qcaRequiredRegion(raw: unknown, what: string): { region: QcaRegion } {
  const region = qcaRegion(record(raw, what, ["region"]).region).region
  if (region === undefined) throw new IpcValidationError("Choose the global or China Qoder region.")
  return { region }
}

function qcaIdentityConnectionTarget({ region, identityId }: Rec): QcaIdentityConnectionTarget {
  return {
    ...qcaRequiredRegion({ region }, "Qoder connection"),
    identityId: pattern(identityId, "identityId", /^idn_[\w-]{1,128}$/u),
  }
}

function qcaConnectionPayload(raw: unknown, what: string, fields: readonly string[]): { r: Rec; target: QcaConnectionTarget } {
  const botScoped = typeof raw === "object" && raw !== null && Object.hasOwn(raw, "botId")
  const r = record(raw, what, [...(botScoped ? ["botId"] : ["region", "identityId"]), ...fields])
  return { r, target: botScoped ? { botId: pattern(r.botId, "botId", /^qca-[a-f0-9]{32}$/u) } : qcaIdentityConnectionTarget(r) }
}

function marketplaceTarget(raw: unknown): MarketplaceTarget {
  const target = record(raw, "marketplace target", ["qcaBotId", "botId", "ref"])
  if (target.qcaBotId !== undefined) {
    if (target.botId !== undefined || target.ref !== undefined) throw new IpcValidationError("Choose one marketplace target.")
    return { qcaBotId: pattern(target.qcaBotId, "qcaBotId", /^qca-[0-9a-f]{32}$/u) }
  }
  return { botId: opaque(target.botId, "botId"), ref: pattern(target.ref, "ref", AGENT_REF) }
}

function qcaSettingsMutation(raw: unknown): AgentSettingsMutation {
  const { kind, mode } = typeof raw === "object" && raw !== null ? raw as Rec : {}
  const what = "Qoder settings change"
  if (kind === "model") {
    if (mode === "set") {
      const r = record(raw, what, ["kind", "mode", "model", "effort"])
      const model = pattern(r.model, "model", QCA_SETTINGS_MODEL_ID)
      const effort = r.effort === undefined ? undefined : pattern(r.effort, "effort", QCA_SETTINGS_EFFORT_ID)
      return { kind, mode, model, ...(effort === undefined ? {} : { effort }) }
    }
    if (mode === "inherit") {
      record(raw, what, ["kind", "mode"])
      return { kind, mode }
    }
  }
  if (mode === "set" || mode === "off" || mode === "inherit") {
    if (kind === "skill" && mode === "set") {
      const r = record(raw, what, ["kind", "mode", "id", "version"])
      const id = pattern(r.id, "skill", QCA_SETTINGS_SKILL_ID)
      const version = r.version === undefined ? undefined : pattern(r.version, "version", QCA_SETTINGS_SKILL_VERSION)
      return { kind, mode, id, ...(version === undefined ? {} : { version }) }
    }
    if (kind === "skill" && mode !== "set") {
      const { id } = record(raw, what, ["kind", "mode", "id"])
      return { kind, mode, id: pattern(id, "skill", QCA_SETTINGS_SKILL_ID) }
    }
    if (kind === "vault") {
      const { id } = record(raw, what, ["kind", "mode", "id"])
      return { kind, mode, id: pattern(id, "Vault handle", /^[a-f0-9]{32}$/u) }
    }
    if (kind === "mcp") {
      const { id } = record(raw, what, ["kind", "mode", "id"])
      return { kind, mode, id: pattern(id, "MCP server", QCA_SETTINGS_MCP_ID) }
    }
    if (kind === "webFetch") {
      record(raw, what, ["kind", "mode"])
      return { kind, mode }
    }
  }
  throw new IpcValidationError("Choose a supported Qoder settings change.")
}

function boundedInt(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new IpcValidationError(`${field} must be an integer between ${min} and ${max}`)
  }
  return value
}

function parseSkillInstallTarget(raw: unknown): SkillInstallTarget {
  const r = record(raw, "target", ["scope", "agentRef", "enable"])
  if (r.scope === "library") {
    if (r.agentRef !== undefined || r.enable !== undefined) throw new IpcValidationError("library target takes no agentRef or enable")
    return { scope: "library" }
  }
  if (r.scope === "agent") {
    if (r.enable !== undefined && typeof r.enable !== "boolean") throw new IpcValidationError("enable must be true or false")
    return { scope: "agent", agentRef: pattern(r.agentRef, "agentRef", AGENT_REF), ...(r.enable === undefined ? {} : { enable: r.enable }) }
  }
  throw new IpcValidationError("target.scope must be library or agent")
}

function parseSkillInstallInput(raw: unknown): SkillInstallInput {
  const r = record(raw, "skills.install", ["botId", "target", "force", "kind", "source", "gitRef", "subdirectory", "fromAgent", "librarySkill"])
  const botId = opaque(r.botId, "botId")
  const target = parseSkillInstallTarget(r.target)
  if (r.force !== undefined && typeof r.force !== "boolean") throw new IpcValidationError("force must be true or false")
  const base = { botId, target, ...(r.force === undefined ? {} : { force: r.force }) }
  if (r.kind === "source") {
    const source = text(r.source, "source", 2048).trim()
    const gitRef = r.gitRef === undefined ? undefined : text(r.gitRef, "gitRef", 512, { empty: true }).trim()
    const subdirectory = r.subdirectory === undefined ? undefined : text(r.subdirectory, "subdirectory", 1024, { empty: true }).trim()
    return { ...base, kind: "source", source, ...(gitRef ? { gitRef } : {}), ...(subdirectory ? { subdirectory } : {}) }
  }
  if (r.kind === "fromAgent") {
    const from = record(r.fromAgent, "fromAgent", ["ref", "skill"])
    return { ...base, kind: "fromAgent", fromAgent: { ref: pattern(from.ref, "fromAgent.ref", AGENT_REF), skill: pattern(from.skill, "fromAgent.skill", SKILL_NAME) } }
  }
  if (r.kind === "librarySkill") {
    return { ...base, kind: "librarySkill", librarySkill: pattern(r.librarySkill, "librarySkill", SKILL_NAME) }
  }
  throw new IpcValidationError("kind must be source, fromAgent, or librarySkill")
}

function stringMap(raw: unknown, field: string, maxEntries: number, maxKey: number, maxVal: number): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new IpcValidationError(`${field} must be an object`)
  const entries = Object.entries(raw as Rec)
  if (entries.length > maxEntries) throw new IpcValidationError(`${field}: at most ${maxEntries} entries`)
  const out: Record<string, string> = {}
  for (const [k, v] of entries) {
    const key = text(k, `${field} key`, maxKey).trim()
    const val = text(v, `${field}[${key}]`, maxVal, { empty: true })
    Object.defineProperty(out, key, { value: val, enumerable: true, writable: true, configurable: true })
  }
  return out
}

function parseMcpAddInput(raw: unknown): McpAddInput {
  const r = record(raw, "mcp.add", [
    "botId", "serverId", "label", "readOnly", "timeoutMs", "transport",
    "url", "allowPrivate", "authKind", "headers", "secretHeaderNames",
    "clientId", "scopes", "resource", "authorizationServer",
    "command", "args", "cwd", "env", "secretEnvNames", "secretFiles",
  ])
  const botId = opaque(r.botId, "botId")
  const serverId = pattern(r.serverId, "serverId", MCP_SERVER_ID)
  const label = text(r.label, "label", 200).trim()
  if (typeof r.readOnly !== "boolean") throw new IpcValidationError("readOnly must be true or false")
  const timeoutMs = r.timeoutMs === undefined ? undefined : boundedInt(r.timeoutMs, "timeoutMs", 1_000, 300_000)
  const common = { botId, serverId, label, readOnly: r.readOnly, ...(timeoutMs === undefined ? {} : { timeoutMs }) }
  if (r.transport === "stdio") {
    const command = text(r.command, "command", 1024).trim()
    const args = r.args === undefined ? undefined : (Array.isArray(r.args) && r.args.length <= 64
      ? r.args.map(item => text(item, "args[]", 4096, { empty: true }))
      : (() => { throw new IpcValidationError("args must be an array of at most 64 strings") })())
    const cwd = r.cwd === undefined ? undefined : text(r.cwd, "cwd", 2048, { empty: true }).trim()
    const env = r.env === undefined ? undefined : stringMap(r.env, "env", 32, 64, 4096)
    const secretEnvNames = r.secretEnvNames === undefined ? undefined : (Array.isArray(r.secretEnvNames) && r.secretEnvNames.length <= 8
      ? r.secretEnvNames.map(item => pattern(item, "secretEnvNames[]", /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u))
      : (() => { throw new IpcValidationError("secretEnvNames must have at most 8 env var names") })())
    const secretFiles = r.secretFiles === undefined ? undefined : (Array.isArray(r.secretFiles) && r.secretFiles.length <= 8
      ? r.secretFiles.map(item => {
        const f = record(item, "secretFiles[]", ["name", "env"])
        return { name: pattern(f.name, "secretFiles[].name", /^[A-Za-z0-9._-]{1,64}$/u), env: pattern(f.env, "secretFiles[].env", /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u) }
      })
      : (() => { throw new IpcValidationError("secretFiles must have at most 8 entries") })())
    return {
      ...common, transport: "stdio", command,
      ...(args ? { args } : {}),
      ...(cwd ? { cwd } : {}),
      ...(env ? { env } : {}),
      ...(secretEnvNames ? { secretEnvNames } : {}),
      ...(secretFiles ? { secretFiles } : {}),
    }
  }
  if (r.transport !== "streamable-http") throw new IpcValidationError("transport must be streamable-http or stdio")
  const url = text(r.url, "url", 2048).trim()
  let parsedUrl: URL
  try { parsedUrl = new URL(url) } catch { throw new IpcValidationError("url must be a valid http or https URL") }
  if ((parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") || parsedUrl.username !== "" || parsedUrl.password !== "" || parsedUrl.search !== "" || parsedUrl.hash !== "") {
    throw new IpcValidationError("url must be http or https without credentials, query, or fragment")
  }
  if (r.allowPrivate !== undefined && typeof r.allowPrivate !== "boolean") throw new IpcValidationError("allowPrivate must be true or false")
  const httpCommon = { ...common, transport: "streamable-http" as const, url: parsedUrl.toString(), ...(r.allowPrivate === undefined ? {} : { allowPrivate: r.allowPrivate }) }
  if (r.authKind === "none" || r.authKind === "bearer") return { ...httpCommon, authKind: r.authKind }
  if (r.authKind === "headers") {
    const headers = r.headers === undefined ? undefined : stringMap(r.headers, "headers", 16, 64, 2048)
    if (!Array.isArray(r.secretHeaderNames) || r.secretHeaderNames.length < 1 || r.secretHeaderNames.length > 8) {
      throw new IpcValidationError("secretHeaderNames must list 1 to 8 header names")
    }
    const secretHeaderNames = r.secretHeaderNames.map(item => pattern(item, "secretHeaderNames[]", /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/u))
    return { ...httpCommon, authKind: "headers", ...(headers ? { headers } : {}), secretHeaderNames }
  }
  if (r.authKind === "oauth") {
    const clientId = r.clientId === undefined ? undefined : text(r.clientId, "clientId", 256, { empty: true }).trim()
    const scopes = r.scopes === undefined ? undefined : (Array.isArray(r.scopes) && r.scopes.length <= 32
      ? r.scopes.map(item => text(item, "scopes[]", 128).trim())
      : (() => { throw new IpcValidationError("scopes must have at most 32 entries") })())
    const resource = r.resource === undefined ? undefined : text(r.resource, "resource", 2048, { empty: true }).trim()
    const authorizationServer = r.authorizationServer === undefined ? undefined : text(r.authorizationServer, "authorizationServer", 2048, { empty: true }).trim()
    return {
      ...httpCommon, authKind: "oauth",
      ...(clientId ? { clientId } : {}),
      ...(scopes && scopes.length > 0 ? { scopes } : {}),
      ...(resource ? { resource } : {}),
      ...(authorizationServer ? { authorizationServer } : {}),
    }
  }
  throw new IpcValidationError("authKind must be none, bearer, headers, or oauth")
}

/** The non-secret arguments of Add a model: names from the schema, each a bounded string or a bounded list of strings. */
function modelValues(raw: unknown): ModelAddValues {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new IpcValidationError("values: an object is required")
  const entries = Object.entries(raw as Rec)
  if (entries.length > MODEL_ARGS_MAX) throw new IpcValidationError("values: too many fields")
  const out: ModelAddValues = {}
  for (const [name, value] of entries) {
    if (!MODEL_ARG_NAME.test(name)) throw new IpcValidationError("values: a field name is not valid")
    if (typeof value === "string") { out[name] = text(value, name, MODEL_TEXT_MAX, { empty: true }); continue }
    if (!Array.isArray(value)) throw new IpcValidationError(`${name} must be text or a list of text`)
    if (value.length > MODEL_LIST_MAX) throw new IpcValidationError(`${name}: at most ${MODEL_LIST_MAX} entries`)
    out[name] = value.map((entry) => text(entry, name, 200, { empty: true }))
  }
  return out
}

/**
 * The values a secure-input submit carries: field name to secret, each a string of 1 to 8192 characters (a `file:` field: 1 to 65536 BYTES, no NUL).
 * It may be empty: a field whose content the main process read from a file is not sent by the page. Every error here names a
 * field or a limit and never a value: the page's typed secret must not come back in a message.
 */
function secretValues(raw: unknown): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new IpcValidationError("values: an object is required")
  const entries = Object.entries(raw as Rec)
  if (entries.length > MAX_SECURE_FIELDS) throw new IpcValidationError(`values: at most ${MAX_SECURE_FIELDS} fields`)
  const out: Record<string, string> = {}
  for (const [name, value] of entries) {
    if (!isSafeFieldName(name)) throw new IpcValidationError("values: a field name is not valid")
    if (typeof value !== "string") throw new IpcValidationError(`${name} must be a string`)
    if (value.trim() === "") throw new IpcValidationError(`${name} must not be empty`)
    if (isFileFieldName(name)) {
      if (utf8Bytes(value) > FILE_VALUE_MAX_BYTES) throw new IpcValidationError(`${name} is too long (at most ${FILE_VALUE_MAX_BYTES} bytes)`)
      if (value.includes("\0")) throw new IpcValidationError(`${name} must be text`)
    } else if (Array.from(value).length > SECRET_VALUE_MAX) throw new IpcValidationError(`${name} is too long (at most ${SECRET_VALUE_MAX} characters)`)
    Object.defineProperty(out, name, { value, enumerable: true, writable: true, configurable: true })
  }
  return out
}

/** Where a placed Agent is created when the owner decides: on the other machine, or on the one the proposal lives on. Only an `approve` carries it. */
export type PlaceChoice = "there" | "here"
function placeChoice(raw: unknown, decision: string): PlaceChoice | undefined {
  if (raw === undefined) return undefined
  if (raw !== "there" && raw !== "here") throw new IpcValidationError("where must be there or here")
  if (decision !== "approve") throw new IpcValidationError("where can only go with approve")
  return raw
}

/** `{ requestId, field }` of a file field: the name must be a `file:` field name. */
function fileField(raw: unknown, what: string): { requestId: string; field: string } {
  const r = record(raw, what, ["requestId", "field"])
  const field = typeof r.field === "string" ? r.field : ""
  if (!isSafeFieldName(field) || !isFileFieldName(field)) throw new IpcValidationError("field must be a file field")
  return { requestId: pattern(r.requestId, "requestId", SECURE_REQUEST_ID), field }
}

// ---- group chat validators

/** Decisions one `dream.report.decide` may carry (a section holds at most 50 candidates, a report at most 10 sections). */
const DREAM_DECISIONS_MAX = 100
const groupId = (value: unknown): string => pattern(value, "groupId", GROUP_ID)
const agentRefOf = (raw: unknown, what: string): AgentTarget => {
  const r = record(raw, what, ["ownerAccountId", "agentId"])
  return { ownerAccountId: opaque(r.ownerAccountId, "ownerAccountId"), agentId: opaque(r.agentId, "agentId") }
}
/** 1 to `max` distinct Agent refs. */
function agentRefs(raw: unknown, what: string, max: number, min = 1): AgentTarget[] {
  if (!Array.isArray(raw)) throw new IpcValidationError(`${what} must be a list of Agents`)
  if (raw.length < min) throw new IpcValidationError(`${what}: pick at least ${min} Agent${min === 1 ? "" : "s"}`)
  if (raw.length > max) throw new IpcValidationError(`${what}: at most ${max} Agents`)
  const agents = raw.map((item) => agentRefOf(item, what))
  if (new Set(agents.map((agent) => `${agent.ownerAccountId}\u0001${agent.agentId}`)).size !== agents.length) throw new IpcValidationError(`${what} must not repeat an Agent`)
  return agents
}
/** A group's name: one printable line, 1 to 120 characters. */
function groupName(value: unknown): string {
  const name = text(value, "name", GROUP_LIMITS.name).trim()
  // eslint-disable-next-line no-control-regex
  if (name === "" || /[\u0000-\u001f\u007f]/u.test(name)) throw new IpcValidationError("name must be one line of text")
  return name
}
function groupRouting(raw: unknown): GroupRoutingView {
  const r = record(raw, "routing", ["policy", "facilitator", "unbounded"])
  if (typeof r.policy !== "string" || !(GROUP_ROUTING_POLICIES as readonly string[]).includes(r.policy)) throw new IpcValidationError(`routing.policy must be ${GROUP_ROUTING_POLICIES.join(", ")}`)
  const policy = r.policy as GroupRoutingView["policy"]
  if (policy === "facilitator") return { policy, facilitator: agentRefOf(r.facilitator, "routing.facilitator") }
  if (r.facilitator !== undefined) throw new IpcValidationError("routing.facilitator belongs to the facilitator policy only")
  if (r.unbounded !== undefined) {
    if (typeof r.unbounded !== "boolean") throw new IpcValidationError("routing.unbounded must be true or false")
    if (r.unbounded && policy !== "open") throw new IpcValidationError("routing.unbounded belongs to the open policy only")
    if (r.unbounded) return { policy, unbounded: true }
  }
  return { policy }
}
/** A message: 1 to 16,000 characters, well formed, no control characters other than tab and line breaks (the engine's own rule). */
function groupText(value: unknown, options: { empty?: boolean } = {}): string {
  const body = text(value, "text", GROUP_LIMITS.message, options)
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(body) || /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/u.test(body)) throw new IpcValidationError("text must not contain control characters")
  return body
}
/** A list of opaque attachment handles (staged files or a group's files): each a handle this process minted, no repeats. */
function handleList(value: unknown, field: string, max: number): string[] {
  if (!Array.isArray(value) || value.length > max) throw new IpcValidationError(`${field} must be a list of at most ${max} files`)
  const handles = value.map((item) => pattern(item, field, ATTACHMENT_HANDLE))
  if (new Set(handles).size !== handles.length) throw new IpcValidationError(`${field} names a file twice`)
  return handles
}
/** A group's file limits, inside the engine's own bounds (the engine checks them again). */
function filesPatch(raw: unknown): GroupFilesPatch {
  const r = record(raw, "files", ["maxFileBytes", "quotaBytes", "retention"])
  const whole = (value: unknown, field: string, min: number, max: number): number => {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) throw new IpcValidationError(`${field} must be a whole number of bytes from ${min} to ${max}`)
    return value
  }
  if (r.maxFileBytes === undefined && r.quotaBytes === undefined && r.retention === undefined) throw new IpcValidationError("files: nothing to change")
  if (r.retention !== undefined && !(FILE_RETENTIONS as readonly unknown[]).includes(r.retention)) throw new IpcValidationError("retention must be forever, 90d or 30d")
  return {
    ...(r.maxFileBytes === undefined ? {} : { maxFileBytes: whole(r.maxFileBytes, "maxFileBytes", FILE_BOUNDS.maxFileMin, FILE_BOUNDS.maxFileMax) }),
    ...(r.quotaBytes === undefined ? {} : { quotaBytes: whole(r.quotaBytes, "quotaBytes", FILE_BOUNDS.quotaMin, FILE_BOUNDS.quotaMax) }),
    ...(r.retention === undefined ? {} : { retention: r.retention as GroupFilesPatch["retention"] & string }),
  }
}
const scopeOf = (value: unknown): string => pattern(value, "scope", ATTACH_SCOPE)
/** The name of a file an A2A peer sent: a name, never a path. */
function a2aFileName(value: unknown): string {
  const name = text(value, "name", 512)
  if (/[/\\\x00-\x1f]/u.test(name) || name === "." || name === "..") throw new IpcValidationError("Expected a file name")
  return name
}
const attachHandle = (value: unknown): string => pattern(value, "handle", ATTACHMENT_HANDLE)
/** A path the preload resolved from a dropped file: absolute, one line, no NUL. (The page cannot call this channel with its own words: it has no way to name a path.) */
const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\)[^\u0000-\u001f]*$/u
function droppedPaths(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > ATTACH_LIMITS.staged) throw new IpcValidationError(`paths must be a list of 1 to ${ATTACH_LIMITS.staged} files`)
  return value.map((item) => { if (typeof item !== "string" || item.length > LIMITS.path || !ABSOLUTE_PATH.test(item)) throw new IpcValidationError("a dropped file has no usable path"); return item })
}
/** The seq of a `turn.granted` event: a whole number from 1. */
const grantSeq = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new IpcValidationError("grantSeq must be a positive whole number")
  return value
}
const seqNumber = (value: unknown, field: string): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new IpcValidationError(`${field} must be a non-negative integer`)
  return value
}

/** One chat of a DingTalk robot, named by its conversation id. */
function robotChat(raw: unknown, what: string): { botId: string; conversation: string } {
  const r = record(raw, what, ["botId", "conversation"])
  if (typeof r.conversation !== "string" || !ROBOT_CHAT_ID.test(r.conversation)) throw new IpcValidationError("Invalid DingTalk chat.")
  return { botId: opaque(r.botId, "botId"), conversation: r.conversation }
}

const pmId = (value: unknown) => pattern(value, "identifier", /^[a-zA-Z0-9_-]{1,128}$/u)
const pmChatContactId = (value: unknown) => {
  if (typeof value !== "string") throw new IpcValidationError("Invalid identifier.")
  if (value.startsWith("hub:")) {
    if (value.includes("..") || value.includes("/") || value.includes("\\")) throw new IpcValidationError("Invalid identifier.")
    return pattern(value, "identifier", /^hub:[a-zA-Z0-9_.-]{1,128}(?:::[a-zA-Z0-9_.-]{1,128})?$/u)
  }
  return pmId(value)
}
function parsePmChatInput(raw: unknown): PmChatInput {
  const op = (raw as { op?: unknown } | null)?.op
  const read = (...fields: string[]) => record(raw, "pmChat", ["op", ...fields])
  switch (op) {
    case "list": read(); return { op }
    case "open": case "refresh": return { op, contactId: pmChatContactId(read("contactId").contactId) }
    case "cancel": {
      const r = read("contactId", "threadId")
      return { op, contactId: pmChatContactId(r.contactId), threadId: pmChatContactId(r.threadId) }
    }
    case "send": {
      const r = read("contactId", "threadId", "submission", "text")
      const body = text(r.text, "message", 4096)
      if (!body.trim() || body.includes("\0")) throw new IpcValidationError("Invalid message.")
      return {
        op,
        contactId: pmChatContactId(r.contactId),
        submission: pmId(r.submission),
        text: body,
        ...(r.threadId !== undefined ? { threadId: pmChatContactId(r.threadId) } : {}),
      }
    }
    default: throw new IpcValidationError("Invalid PM chat operation.")
  }
}
function pmCommand(raw: unknown): Payloads[typeof CHANNELS.pmLink] {
  const invalid = () => new IpcValidationError("Invalid Agent links request.")
  const op = (raw as { op?: unknown } | null)?.op
  const request = (...fields: string[]) => record(raw, "pm-link", ["op", ...fields])
  const route = (r: Rec) => {
    if (r.route !== "flybots:inbox") throw invalid()
    return "flybots:inbox"
  }
  const body = (value: unknown) => {
    const result = text(value, "message", 4096)
    if (result.includes("\0")) throw invalid()
    return result
  }
  switch (op) {
    case "status": case "sync": case "import": case "disable": case "copyIdentity":
      request()
      return { op }
    case "export": {
      const r = request("route", "name")
      const name = text(r.name, "name", 80).trim()
      if (/[\p{Cc}\p{Cf}]/u.test(name)) throw invalid()
      return { op, name, route: route(r) }
    }
    case "grant": case "revoke": {
      const r = request("route", "contactId")
      return { op, route: route(r), contactId: pmId(r.contactId) }
    }
    case "remove": {
      const r = request("contactId")
      return { op, contactId: pmId(r.contactId) }
    }
    case "configure": {
      const rawNetwork = request("network").network
      const network = record(rawNetwork, "network", ["mode", "url", "certPin"])
      if (network.mode === "official" || network.mode === "off" || network.mode === "auto") {
        record(rawNetwork, "network", ["mode"])
        return { op, network: { mode: network.mode } }
      }
      if (network.mode !== "custom") throw invalid()
      const url = text(network.url, "relay", 512)
      if (!/^(?:https?|wss?):\/\/[^\s\p{Cc}\p{Cf}\\/?#@]+\/?$/iu.test(url)) throw invalid()
      let parsed: URL
      try { parsed = new URL(url) } catch { throw invalid() }
      if (parsed.hostname.replace(/\.$/u, "") === "voxloom.cloud.run") throw invalid()
      const certPin = network.certPin === undefined ? undefined : pattern(network.certPin, "pin", /^(?:[a-f\d]{64}|(?:[a-f\d]{2}:){31}[a-f\d]{2})$/iu)
      if (certPin && !["https:", "wss:"].includes(parsed.protocol)) throw invalid()
      return { op, network: { mode: "custom", url, ...(certPin ? { certPin } : {}) } }
    }
    case "send": {
      const r = request("contactId", "messageId", "taskId", "text")
      return { op, contactId: pmId(r.contactId), messageId: pmId(r.messageId), text: body(r.text),
        ...(r.taskId === undefined ? {} : { taskId: pmId(r.taskId) }) }
    }
    case "decide": {
      const r = request("taskId", "route", "revision", "action", "text")
      const { action, revision } = r
      if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) throw invalid()
      const target = { taskId: pmId(r.taskId), route: route(r), revision }
      if (action === "accept" || action === "decline") {
        if (r.text !== undefined) throw invalid()
        return { op, action, ...target }
      }
      if (action !== "progress" && action !== "question" && action !== "complete" && action !== "fail") throw invalid()
      return { op, action, ...target, text: body(r.text) }
    }
    case "cancel": return { op, taskId: pmId(request("taskId").taskId) }
    default: throw invalid()
  }
}

export const parsers: { [C in InvokeChannel]: (raw: unknown) => Payloads[C] } = {
  [CHANNELS.pmLink]: pmCommand,
  [CHANNELS.pmHub]: (raw): Payloads[typeof CHANNELS.pmHub] => {
    const r = record(raw, "pmHub", ["op", "serverUrl", "username", "password"])
    if (r.op === "status" || r.op === "refresh" || r.op === "logout") return { op: r.op }
    if (r.op === "register" || r.op === "login") {
      if (typeof r.username !== "string" || !r.username.trim() || typeof r.password !== "string" || r.password.length < 6) {
        throw new IpcValidationError("Username and password (6+ chars) are required.")
      }
      const serverUrl = typeof r.serverUrl === "string" && r.serverUrl.trim() ? r.serverUrl.trim() : undefined
      return { op: r.op, ...(serverUrl ? { serverUrl } : {}), username: r.username.trim(), password: r.password }
    }
    throw new IpcValidationError("Unknown pmHub operation.")
  },
  [CHANNELS.pmHubChat]: parsePmChatInput,
  [CHANNELS.appStatus]: nothing,
  [CHANNELS.fullscreenStatus]: nothing,
  [CHANNELS.fullscreenExit]: nothing,
  [CHANNELS.appPage]: (raw) => {
    const r = record(raw, "app.page", ["page", "section"])
    if (r.page !== "qca" && r.page !== "local") throw new IpcValidationError("page must be qca or local")
    if (r.section !== undefined) {
      if (r.page !== "local" || r.section !== "agent-links") throw new IpcValidationError("Unknown local section.")
      return { page: r.page, section: r.section }
    }
    return { page: r.page }
  },
  [CHANNELS.unreadReport]: (raw) => {
    const r = record(raw, "unread.report", ["count"])
    if (typeof r.count !== "number" || !Number.isSafeInteger(r.count)) throw new IpcValidationError("count must be a whole number")
    return { count: Math.min(UNREAD_MAX, Math.max(0, r.count)) }
  },
  [CHANNELS.botsList]: optionalBot("bots.list"),
  [CHANNELS.agentsList]: (raw) => ({ botId: opaque(record(raw, "agents.list", ["botId"]).botId, "botId") }),
  [CHANNELS.pzone]: (raw) => {
    const r = record(raw, "pzone.agent", ["botId", "agent", "command"])
    const target = { botId: opaque(r.botId, "botId"), agent: agentRefOf(r.agent, "agent") }
    const c = record(r.command, "plaza command", ["action", "handle", "displayName", "level"])
    switch (c.action) {
      case "join":
        record(c, "join", ["action", "handle", "displayName"])
        return { ...target, command: { action: c.action, handle: pattern(c.handle, "handle", PZONE_HANDLE), displayName: text(c.displayName, "displayName", 40).trim() } }
      case "roaming":
        record(c, "roaming", ["action", "level"])
        if (!isPlazaRoaming(c.level)) throw new IpcValidationError("Choose a PZone visit frequency.")
        return { ...target, command: { action: c.action, level: c.level } }
      case "status": case "connect": case "backup": case "restore": case "claim": case "visit": case "visit-notice":
        record(c, "plaza command", ["action"])
        return { ...target, command: { action: c.action } }
      default: throw new IpcValidationError("Choose a PZone action.")
    }
  },
  [CHANNELS.conversationsList]: (raw) => ({ botId: opaque(record(raw, "conversations.list", ["botId"]).botId, "botId") }),
  [CHANNELS.conversationsRuns]: (raw) => {
    const r = record(raw, "conversations.runs", ["botId", "conversationId"])
    return { botId: opaque(r.botId, "botId"), conversationId: pattern(r.conversationId, "conversationId", CONVERSATION_ID) }
  },
  [CHANNELS.runsStart]: (raw) => {
    const r = record(raw, "runs.start", ["botId", "agent", "input", "conversation", "attachClipboard", "images"])
    const agent = record(r.agent, "agent", ["ownerAccountId", "agentId"])
    if (r.attachClipboard !== undefined && r.attachClipboard !== true) throw new IpcValidationError("attachClipboard must be true when present")
    const images = r.images === undefined ? undefined : handleList(r.images, "images", ATTACH_LIMITS.runImages)
    return {
      ...(images === undefined || images.length === 0 ? {} : { images }),
      ...(r.attachClipboard === true ? { attachClipboard: true as const } : {}),
      ...(r.management === undefined ? {} : { management: r.management }),
      botId: opaque(r.botId, "botId"),
      agent: { ownerAccountId: opaque(agent.ownerAccountId, "ownerAccountId"), agentId: opaque(agent.agentId, "agentId") },
      input: text(r.input, "input", LIMITS.input),
      conversation: pattern(r.conversation, "conversation", CONVERSATION_ID),
    }
  },
  [CHANNELS.runsAttach]: (raw) => { const r = record(raw, "runs.attach", ["botId", "runId"]); return { botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId") } },
  [CHANNELS.runsGet]: (raw) => { const r = record(raw, "runs.get", ["botId", "runId"]); return { botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId") } },
  [CHANNELS.runsSteer]: (raw) => {
    const r = record(raw, "runs.steer", ["botId", "runId", "inputId", "message"])
    return { botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId"), inputId: opaque(r.inputId, "inputId"), message: text(r.message, "message", LIMITS.input) }
  },
  [CHANNELS.runsReply]: (raw) => {
    const r = record(raw, "runs.reply", ["botId", "runId", "expectedRevision", "message"])
    return { botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId"), expectedRevision: revision(r.expectedRevision), message: text(r.message, "message", LIMITS.reply) }
  },
  [CHANNELS.runsApprove]: (raw) => {
    const r = record(raw, "runs.approve", ["botId", "runId", "approvalId", "expectedRevision", "decision", "where"])
    if (r.decision !== "approve" && r.decision !== "reject" && r.decision !== "approve_always") throw new IpcValidationError("decision must be approve, reject or approve_always")
    const where = placeChoice(r.where, r.decision)
    return { botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId"), approvalId: opaque(r.approvalId, "approvalId"), expectedRevision: revision(r.expectedRevision), decision: r.decision, ...(where === undefined ? {} : { where }) }
  },
  [CHANNELS.runsCancel]: (raw) => { const r = record(raw, "runs.cancel", ["botId", "runId"]); return { botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId") } },
  [CHANNELS.runsActivity]: (raw) => {
    const r = record(raw, "runs.activity", ["botId", "runId", "after"])
    if (r.after !== undefined && (typeof r.after !== "number" || !Number.isSafeInteger(r.after) || r.after < 0)) throw new IpcValidationError("after must be a non-negative integer")
    return { botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId"), ...(r.after === undefined ? {} : { after: r.after }) }
  },
  [CHANNELS.runsMetrics]: (raw) => {
    const r = record(raw, "runs.metrics", ["botId", "ownerAccountId", "runIds"])
    if (!Array.isArray(r.runIds) || r.runIds.length === 0 || r.runIds.length > 16) throw new IpcValidationError("runIds must be a non-empty array of at most 16 ids")
    return {
      botId: opaque(r.botId, "botId"),
      ownerAccountId: opaque(r.ownerAccountId, "ownerAccountId"),
      runIds: r.runIds.map((id, idx) => opaque(id, `runIds[${idx}]`)),
    }
  },
  [CHANNELS.openExternal]: (raw) => ({ url: parseExternalUrl(record(raw, "app.openExternal", ["url"]).url) }),
  [CHANNELS.sidecarRetry]: optionalBot("sidecar.retry"),
  [CHANNELS.sidecarRestart]: nothing,
  [CHANNELS.qcaCatalog]: raw => raw === undefined ? undefined : qcaRegion(record(raw, "qca.catalog", ["region"]).region),
  [CHANNELS.qcaCredential]: raw => qcaRegion(record(raw, "qca.credential", ["region"]).region),
  [CHANNELS.qcaSetup]: (raw) => {
    const existing = typeof raw === "object" && raw !== null && "template" in raw
    const r = record(raw, "qca.setup", existing ? ["identity", "template", "region", "managedQca"] : ["identity", "name", "environment", "submission", "region", "purpose", "example", "managedQca"])
    const id = (field: string, prefix: string) => {
      const value = opaque(r[field], field)
      if (!value.startsWith(prefix) || !/^[A-Za-z0-9_-]+$/u.test(value)) throw new IpcValidationError(`Invalid Qoder ${field}.`)
      return value
    }
    const identity = id("identity", "idn_")
    const region = qcaRegion(r.region)
    const purpose = r.purpose === undefined ? undefined : text(r.purpose, "purpose", 512).trim()
    const example = r.example === undefined ? undefined : text(r.example, "example", 512).trim()
    if (r.managedQca !== undefined && r.managedQca !== true) throw new IpcValidationError("Invalid Qoder collaboration setting.")
    if (example && !purpose) throw new IpcValidationError("Enter the assistant's public purpose before adding an example.")
    return existing ? { ...region, identity, template: id("template", "tmpl_"), ...(r.managedQca === true ? { managedQca: true as const } : {}) }
      : { ...region, identity, environment: id("environment", "env_"), name: botName(r.name), submission: opaque(r.submission, "submission"), ...(purpose ? { purpose } : {}), ...(example ? { example } : {}), ...(r.managedQca === true ? { managedQca: true as const } : {}) }
  },
  [CHANNELS.peersList]: nothing,
  [CHANNELS.peersSetPair]: raw => {
    const r = record(raw, "peers.setPair", ["firstBotId", "secondBotId", "enabled"])
    const firstBotId = opaque(r.firstBotId, "firstBotId")
    const secondBotId = opaque(r.secondBotId, "secondBotId")
    if (firstBotId === secondBotId || typeof r.enabled !== "boolean") throw new IpcValidationError("Choose two different servers and a collaboration setting.")
    return { firstBotId, secondBotId, enabled: r.enabled }
  },
  [CHANNELS.peersSetQcaHost]: raw => {
    const r = record(raw, "peers.setQcaHost", ["botId", "serverId"])
    return { botId: opaque(r.botId, "botId"), serverId: r.serverId === null ? null : opaque(r.serverId, "serverId") }
  },
  [CHANNELS.serversAdd]: (raw) => {
    const r = record(raw, "servers.add", ["host", "name", "home"])
    if (r.home !== undefined && r.home !== true) throw new IpcValidationError("home must be true when given.")
    const host = parseRemoteHost(text(r.host, "host", 320))
    if (host === null) throw new IpcValidationError(REMOTE_HOST_HINT)
    return { host, ...(r.name === undefined ? {} : { name: botName(r.name) }), ...(r.home === true ? { home: true as const } : {}) }
  },
  [CHANNELS.serversSetHome]: (raw) => ({ botId: opaque(record(raw, "servers.setHome", ["botId"]).botId, "botId") }),
  [CHANNELS.serversStopResident]: (raw) => ({ botId: opaque(record(raw, "servers.stopResident", ["botId"]).botId, "botId") }),
  [CHANNELS.computersAccess]: (raw) => {
    const { allowed } = record(raw, "computers.access", ["allowed"])
    if (typeof allowed !== "boolean") throw new IpcValidationError("allowed must be true or false.")
    return { allowed }
  },
  [CHANNELS.desktopToolsSet]: (raw) => {
    const { on } = record(raw, "desktopTools.set", ["on"])
    if (typeof on !== "boolean") throw new IpcValidationError("on must be true or false.")
    return { on }
  },
  [CHANNELS.computersChoose]: (raw) => ({ choice: opaque(record(raw, "computers.choose", ["choice"]).choice, "choice") }),
  [CHANNELS.computersForget]: (raw) => ({ id: opaque(record(raw, "computers.forget", ["id"]).id, "id") }),
  [CHANNELS.accountSignIn]: (raw) => {
    const r = record(raw, "account.signIn", ["origin", "username", "register"])
    const username = text(r.username, "username", 64).trim()
    if (!ACCOUNT_USERNAME.test(username)) throw new IpcValidationError("用户名只能包含字母、数字、点、下划线和短横线。")
    if (r.register !== undefined && r.register !== true) throw new IpcValidationError("register must be true when given.")
    return { ...(r.origin === undefined ? {} : { origin: accountOrigin(r.origin) }), username, ...(r.register === true ? { register: true as const } : {}) }
  },
  [CHANNELS.accountCodeSignIn]: (raw) => {
    const { code } = record(raw, "account.code.signIn", ["code"])
    if (typeof code !== "string" || code.trim() === "" || code.length > 400) throw new IpcValidationError("请输入登录码。")
    return { code }
  },
  [CHANNELS.accountCode]: nothing,
  [CHANNELS.accountCodeState]: nothing,
  [CHANNELS.accountSignOut]: nothing,
  [CHANNELS.accountMergePlan]: nothing,
  [CHANNELS.accountMerge]: nothing,
  [CHANNELS.accountBackup]: (raw) => {
    const { on } = record(raw, "account.backup", ["on"])
    if (typeof on !== "boolean") throw new IpcValidationError("on must be true or false.")
    return { on }
  },
  [CHANNELS.accountBackupNow]: nothing,
  [CHANNELS.accountBringBack]: nothing,
  [CHANNELS.backups]: nothing,
  [CHANNELS.backupsRestore]: (raw) => ({ id: opaque(record(raw, "backups.restore", ["id"]).id, "id") }),
  [CHANNELS.backupsDelete]: (raw) => ({ id: opaque(record(raw, "backups.delete", ["id"]).id, "id") }),
  [CHANNELS.accountHost]: nothing,
  [CHANNELS.accountHostOpen]: (raw) => ({ origin: accountOrigin(record(raw, "account.host.open", ["origin"]).origin) }),
  [CHANNELS.accountHostClose]: nothing,
  [CHANNELS.accountHostPassword]: nothing,
  [CHANNELS.botsAdd]: (raw) => {
    if (typeof raw === "object" && raw !== null && "acp" in raw) {
      const r = record(raw, "bots.add", ["name", "acp"])
      return { name: botName(r.name), acp: acpTarget(r.acp) }
    }
    const r = record(raw, "bots.add", ["name", "agentUrl", "key"])
    const key = optionalKey(r.key)
    return { name: botName(r.name), agentUrl: agentUrl(r.agentUrl), ...(key === undefined ? {} : { key }) }
  },
  [CHANNELS.botsRemove]: (raw) => ({ botId: opaque(record(raw, "bots.remove", ["botId"]).botId, "botId") }),
  [CHANNELS.botsRevokeCollab]: (raw) => ({ botId: opaque(record(raw, "bots.revokeCollab", ["botId"]).botId, "botId") }),
  [CHANNELS.botsTest]: (raw) => {
    if (typeof raw === "object" && raw !== null && "botId" in raw) return { botId: opaque(record(raw, "bots.test", ["botId"]).botId, "botId") }
    if (typeof raw === "object" && raw !== null && "acp" in raw) return { acp: acpTarget(record(raw, "bots.test", ["acp"]).acp) }
    const r = record(raw, "bots.test", ["agentUrl", "key"])
    const key = optionalKey(r.key)
    return { agentUrl: agentUrl(r.agentUrl), ...(key === undefined ? {} : { key }) }
  },
  [CHANNELS.settingsGet]: nothing,
  [CHANNELS.checkForUpdates]: nothing,
  [CHANNELS.updatesStatus]: nothing,
  [CHANNELS.updatesCheck]: nothing,
  [CHANNELS.updatesDownload]: nothing,
  [CHANNELS.updatesOpenPage]: nothing,
  [CHANNELS.settingsUpdate]: (raw) => {
    const r = record(raw, "settings.update", ["shortcut", "voxloomBin", "dataDir", "dwsBin", "launchAtLogin", "proxy", "a2aSharing", "p2pRelay", "stripImageMetadata", "appearOffline", "theme"])
    const out: SettingsPatch = {}
    if (r.shortcut !== undefined) {
      const value = text(r.shortcut, "shortcut", 64, { empty: true }).trim()
      if (value === "") out.shortcut = ""
      else { const checked = checkAccelerator(value); if (!checked.ok) throw new IpcValidationError(checked.message); out.shortcut = checked.accelerator }
    }
    if (r.voxloomBin !== undefined) out.voxloomBin = pathOrNull(r.voxloomBin, "voxloomBin", { absolute: false })
    if (r.dataDir !== undefined) out.dataDir = pathOrNull(r.dataDir, "dataDir", { absolute: true })
    if (r.dwsBin !== undefined) out.dwsBin = pathOrNull(r.dwsBin, "dwsBin", { absolute: true })
    if (r.launchAtLogin !== undefined) { if (typeof r.launchAtLogin !== "boolean") throw new IpcValidationError("launchAtLogin must be true or false"); out.launchAtLogin = r.launchAtLogin }
    if (r.stripImageMetadata !== undefined) { if (typeof r.stripImageMetadata !== "boolean") throw new IpcValidationError("stripImageMetadata must be true or false"); out.stripImageMetadata = r.stripImageMetadata }
    if (r.appearOffline !== undefined) { if (typeof r.appearOffline !== "boolean") throw new IpcValidationError("appearOffline must be true or false"); out.appearOffline = r.appearOffline }
    if (r.theme !== undefined) { if (!isTheme(r.theme)) throw new IpcValidationError(`theme must be one of ${THEMES.join(", ")}`); out.theme = r.theme }
    if (r.proxy !== undefined) {
      const checked = checkProxySettings(r.proxy)
      if (!checked.ok) throw new IpcValidationError(checked.message)
      out.proxy = checked.value
    }
    if (r.a2aSharing !== undefined) {
      const a = record(r.a2aSharing, "a2aSharing", ["enabled", "host", "port"])
      const patch: A2aSharingPatch = {}
      if (a.enabled !== undefined) {
        if (typeof a.enabled !== "boolean") throw new IpcValidationError("a2aSharing.enabled must be true or false")
        patch.enabled = a.enabled
      }
      if (a.host !== undefined) {
        if (a.host === null) patch.host = null
        else {
          const checked = checkA2aHost(a.host)
          if (!checked.ok) throw new IpcValidationError(checked.message)
          patch.host = checked.value ?? null
        }
      }
      if (a.port !== undefined) {
        if (a.port === null) patch.port = null
        else {
          const checked = checkA2aPort(a.port)
          if (!checked.ok) throw new IpcValidationError(checked.message)
          patch.port = checked.value ?? null
        }
      }
      out.a2aSharing = patch
    }
    if (r.p2pRelay !== undefined) {
      const p = record(r.p2pRelay, "p2pRelay", ["enabled", "url", "certPin"])
      const patch: P2pRelayPatch = {}
      if (p.enabled !== undefined) {
        if (typeof p.enabled !== "boolean") throw new IpcValidationError("p2pRelay.enabled must be true or false")
        patch.enabled = p.enabled
      }
      if (p.url !== undefined) {
        if (p.url === null) patch.url = null
        else {
          const checked = checkP2pRelayUrl(p.url)
          if (!checked.ok) throw new IpcValidationError(checked.message)
          patch.url = checked.value ?? null
        }
      }
      if (p.certPin !== undefined) {
        if (p.certPin === null) patch.certPin = null
        else {
          const checked = checkP2pRelayCertPin(p.certPin)
          if (!checked.ok) throw new IpcValidationError(checked.message)
          patch.certPin = checked.value ?? null
        }
      }
      out.p2pRelay = patch
    }
    return out
  },
  [CHANNELS.quickLoad]: nothing,
  [CHANNELS.quickSave]: quickPrefs,
  [CHANNELS.quickClipboard]: nothing,
  [CHANNELS.quickHide]: nothing,
  [CHANNELS.quickResize]: (raw) => {
    const height = record(raw, "quick.resize", ["height"]).height
    if (typeof height !== "number" || !Number.isFinite(height) || height < 1 || height > 10_000) throw new IpcValidationError("height must be a number between 1 and 10000")
    return { height: Math.round(height) }
  },
  [CHANNELS.quickShowMain]: nothing,
  [CHANNELS.agentExchanges]: (raw) => {
    const agent = record(raw, "agents.exchanges", ["ownerAccountId", "agentId", "botId"])
    return { ...(agent.botId === undefined ? {} : { botId: opaque(agent.botId, "botId") }), ownerAccountId: opaque(agent.ownerAccountId, "ownerAccountId"), agentId: opaque(agent.agentId, "agentId") }
  },
  [CHANNELS.a2aPublish]: (raw) => {
    const agent = record(raw, "a2a.publish", ["ownerAccountId", "agentId", "rotate"])
    if (agent.rotate !== undefined && typeof agent.rotate !== "boolean") throw new Error("a2a.publish.rotate must be a boolean")
    return {
      ownerAccountId: opaque(agent.ownerAccountId, "ownerAccountId"),
      agentId: opaque(agent.agentId, "agentId"),
      ...(agent.rotate === true ? { rotate: true } : {}),
    }
  },
  [CHANNELS.cardsDetectClipboard]: nothing,
  [CHANNELS.a2aShareRefresh]: (raw) => {
    const r = record(raw, "a2a.shareRefresh", ["handle", "revision"])
    return { handle: bundleHandle(r.handle), revision: revision(r.revision) }
  },
  [CHANNELS.a2aShareCopy]: (raw) => ({ handle: bundleHandle(record(raw, "a2a.shareCopy", ["handle"]).handle) }),
  [CHANNELS.a2aShareSaveFile]: (raw) => ({ handle: bundleHandle(record(raw, "a2a.shareSaveFile", ["handle"]).handle) }),
  [CHANNELS.a2aShareCancel]: (raw) => ({ handle: bundleHandle(record(raw, "a2a.shareCancel", ["handle"]).handle) }),
  [CHANNELS.a2aImport]: nothing,
  [CHANNELS.a2aImportPreview]: (raw) => {
    const r = record(raw, "a2a.importPreview", ["botId", "mode", "text", "cardUrl", "allowPrivate", "requiresKey"])
    const botId = opaque(r.botId, "botId")
    if (r.mode === "clipboard" || r.mode === "file") {
      if (r.text !== undefined || r.cardUrl !== undefined || r.allowPrivate !== undefined || r.requiresKey !== undefined) {
        throw new IpcValidationError("a2a.importPreview clipboard/file mode does not take URL fields")
      }
      return { botId, mode: r.mode }
    }
    if (r.mode === "text") {
      if (typeof r.text !== "string" || r.text.length > 8_192) {
        throw new IpcValidationError("a2a.importPreview text mode requires a card string")
      }
      return { botId, mode: "text", text: r.text }
    }
    if (r.mode === "url") {
      const checked = checkAgentUrl(r.cardUrl)
      if (!checked.ok) throw new IpcValidationError(checked.message)
      if (typeof r.allowPrivate !== "boolean") throw new IpcValidationError("allowPrivate must be true or false")
      if (typeof r.requiresKey !== "boolean") throw new IpcValidationError("requiresKey must be true or false")
      return { botId, mode: "url", cardUrl: checked.url, allowPrivate: r.allowPrivate, requiresKey: r.requiresKey }
    }
    throw new IpcValidationError("mode must be clipboard, file, or url")
  },
  [CHANNELS.a2aImportConfirm]: (raw) => {
    const r = record(raw, "a2a.importConfirm", ["handle", "name", "allowPrivate"])
    if (typeof r.allowPrivate !== "boolean") throw new IpcValidationError("allowPrivate must be true or false")
    return { handle: bundleHandle(r.handle), name: botName(r.name), allowPrivate: r.allowPrivate }
  },
  [CHANNELS.a2aImportCancel]: (raw) => ({ handle: bundleHandle(record(raw, "a2a.importCancel", ["handle"]).handle) }),
  [CHANNELS.a2aRefreshAgent]: (raw) => {
    const r = record(raw, "a2a.refreshAgent", ["botId", "ref"])
    return { botId: opaque(r.botId, "botId"), ref: pattern(r.ref, "ref", AGENT_REF) }
  },
  [CHANNELS.a2aRemoveAgent]: (raw) => {
    const r = record(raw, "a2a.removeAgent", ["botId", "ref"])
    return { botId: opaque(r.botId, "botId"), ref: pattern(r.ref, "ref", AGENT_REF) }
  },
  [CHANNELS.a2aInvitesList]: (raw) => ({ botId: opaque(record(raw, "a2a.invitesList", ["botId"]).botId, "botId") }),
  [CHANNELS.a2aInvitesUpdate]: (raw) => {
    const r = record(raw, "a2a.invitesUpdate", ["botId", "tokenId", "label", "wakeOnInbound"])
    const botId = opaque(r.botId, "botId")
    const tokenId = opaque(r.tokenId, "tokenId")
    const patch: { label?: string | null; wakeOnInbound?: boolean } = {}
    if (r.label !== undefined) {
      if (r.label === null) {
        patch.label = null
      } else if (typeof r.label === "string") {
        if (/[\u0000-\u001f\u007f]/u.test(r.label)) throw new IpcValidationError("label must not contain control characters")
        const trimmed = r.label.trim()
        if (trimmed.length > 64) throw new IpcValidationError("label must be at most 64 characters")
        patch.label = trimmed === "" ? null : trimmed
      } else {
        throw new IpcValidationError("label must be a string or null")
      }
    }
    if (r.wakeOnInbound !== undefined) {
      if (typeof r.wakeOnInbound !== "boolean") throw new IpcValidationError("wakeOnInbound must be true or false")
      patch.wakeOnInbound = r.wakeOnInbound
    }
    if (patch.label === undefined && patch.wakeOnInbound === undefined) {
      throw new IpcValidationError("Provide label or wakeOnInbound to update.")
    }
    return { botId, tokenId, ...patch }
  },
  [CHANNELS.a2aInvitesRevoke]: (raw) => {
    const r = record(raw, "a2a.invitesRevoke", ["botId", "tokenId"])
    return { botId: opaque(r.botId, "botId"), tokenId: opaque(r.tokenId, "tokenId") }
  },
  [CHANNELS.a2aInboxList]: (raw) => {
    const r = record(raw, "a2a.inboxList", ["botId", "agent", "limit", "after", "caller"])
    const agent = record(r.agent, "agent", ["ownerAccountId", "agentId"])
    let limit: number | undefined
    if (r.limit !== undefined) {
      if (typeof r.limit !== "number" || !Number.isSafeInteger(r.limit) || r.limit < 1 || r.limit > 100) {
        throw new IpcValidationError("limit must be an integer between 1 and 100")
      }
      limit = r.limit
    }
    let after: string | undefined
    if (r.after !== undefined) {
      if (typeof r.after !== "string" || !/^[A-Za-z0-9._:@-]{1,256}$/u.test(r.after)) {
        throw new IpcValidationError("after cursor is invalid")
      }
      after = r.after
    }
    let caller: string | undefined
    if (r.caller !== undefined) {
      if (typeof r.caller !== "string" || /[\u0000-\u001f\u007f]/u.test(r.caller)) {
        throw new IpcValidationError("caller filter must be printable text")
      }
      const trimmed = r.caller.trim()
      if (trimmed.length === 0 || trimmed.length > 64) {
        throw new IpcValidationError("caller filter must be 1 to 64 characters")
      }
      caller = trimmed
    }
    return {
      botId: opaque(r.botId, "botId"),
      agent: { ownerAccountId: opaque(agent.ownerAccountId, "ownerAccountId"), agentId: opaque(agent.agentId, "agentId") },
      ...(limit === undefined ? {} : { limit }),
      ...(after === undefined ? {} : { after }),
      ...(caller === undefined ? {} : { caller }),
    }
  },
  [CHANNELS.a2aInboxGet]: (raw) => {
    const r = record(raw, "a2a.inboxGet", ["botId", "agent", "taskId"])
    const agent = record(r.agent, "agent", ["ownerAccountId", "agentId"])
    return {
      botId: opaque(r.botId, "botId"),
      agent: { ownerAccountId: opaque(agent.ownerAccountId, "ownerAccountId"), agentId: opaque(agent.agentId, "agentId") },
      taskId: opaque(r.taskId, "taskId"),
    }
  },
  [CHANNELS.a2aInboundPolicyGet]: (raw) => ({ botId: opaque(record(raw, "a2a.inboundPolicyGet", ["botId"]).botId, "botId") }),
  [CHANNELS.a2aInboundPolicySet]: (raw) => {
    const r = record(raw, "a2a.inboundPolicySet", ["botId", "defaultMode", "agentId", "mode"])
    const isMode = (v: unknown): v is A2aInboundModeView => v === "inbox_only" || v === "context" || v === "thread"
    const botId = opaque(r.botId, "botId")
    const hasDefault = r.defaultMode !== undefined
    const hasAgent = r.agentId !== undefined || r.mode !== undefined
    if (!hasDefault && !hasAgent) throw new IpcValidationError("Provide defaultMode or agentId and mode.")
    let defaultMode: A2aInboundModeView | undefined
    if (hasDefault) {
      if (!isMode(r.defaultMode)) throw new IpcValidationError("defaultMode must be inbox_only, context, or thread")
      defaultMode = r.defaultMode
    }
    let agentId: string | undefined
    let mode: A2aInboundModeView | null | undefined
    if (hasAgent) {
      const id = opaque(r.agentId, "agentId")
      if (id === "*") throw new IpcValidationError("agentId cannot be *")
      if (r.mode !== null && !isMode(r.mode)) throw new IpcValidationError("mode must be inbox_only, context, thread, or null")
      agentId = id
      mode = r.mode
    }
    return {
      botId,
      ...(defaultMode === undefined ? {} : { defaultMode }),
      ...(agentId === undefined ? {} : { agentId, mode: mode ?? null }),
    }
  },
  [CHANNELS.a2aMigrateLegacy]: (raw) => ({ botId: opaque(record(raw, "a2a.migrateLegacy", ["botId"]).botId, "botId") }),
  [CHANNELS.a2aGrantsList]: (raw) => {
    const r = record(raw, "a2a.grantsList", ["botId", "agent"])
    const agent = record(r.agent, "agent", ["ownerAccountId", "agentId"])
    return { botId: opaque(r.botId, "botId"), agent: { ownerAccountId: opaque(agent.ownerAccountId, "ownerAccountId"), agentId: opaque(agent.agentId, "agentId") } }
  },
  [CHANNELS.a2aGrantsSet]: (raw) => {
    const r = record(raw, "a2a.grantsSet", ["botId", "agent", "caller", "grant"])
    const agent = record(r.agent, "agent", ["ownerAccountId", "agentId"])
    if (!isA2aCaller(r.caller)) throw new IpcValidationError("caller is not a valid id")
    const grant = record(r.grant, "grant", ["full", "servers"])
    if (typeof grant.full !== "boolean") throw new IpcValidationError("full must be true or false")
    const list = (value: unknown, field: string, max: number): unknown[] => {
      if (!Array.isArray(value) || value.length > max) throw new IpcValidationError(`${field} must be a list of at most ${max}`)
      return value
    }
    const servers = list(grant.servers, "servers", A2A_GRANT_LIMITS.servers).map((item) => {
      const server = record(item, "server", ["serverId", "tools"])
      return { serverId: opaque(server.serverId, "serverId"), tools: list(server.tools, "tools", A2A_GRANT_LIMITS.toolsPerServer).map((entry) => {
        const tool = record(entry, "tool", ["name", "only"])
        const name = text(tool.name, "tool name", 256)
        if (tool.only === undefined) return { name }
        const args = Object.entries(record(tool.only, "only", Object.keys(tool.only ?? {})))
        if (args.length > A2A_GRANT_LIMITS.argumentsPerTool) throw new IpcValidationError("only holds too many arguments")
        return { name, only: Object.fromEntries(args.map(([arg, values]) => {
          const allowed = list(values, "values", A2A_GRANT_LIMITS.valuesPerArgument).map((value) => text(value, "value", A2A_GRANT_LIMITS.valueChars))
          // An empty list would read as "no limit" to a person and as "nothing" to the engine.
          if (allowed.length === 0) throw new IpcValidationError("a limited argument needs at least one value")
          return [text(arg, "argument", 64), allowed]
        })) }
      }) }
    })
    return {
      botId: opaque(r.botId, "botId"),
      agent: { ownerAccountId: opaque(agent.ownerAccountId, "ownerAccountId"), agentId: opaque(agent.agentId, "agentId") },
      caller: r.caller, grant: { full: grant.full, servers },
    }
  },
  [CHANNELS.bundlesExport]: (raw) => {
    const r = record(raw, "bundles.export", ["botId", "agent", "memory", "knowledge"])
    const agent = record(r.agent, "agent", ["ownerAccountId", "agentId"])
    if (typeof r.memory !== "string" || !(BUNDLE_MEMORY_MODES as readonly string[]).includes(r.memory)) throw new IpcValidationError(`memory must be ${BUNDLE_MEMORY_MODES.join(", ")}`)
    if (typeof r.knowledge !== "string" || !(BUNDLE_KNOWLEDGE_MODES as readonly string[]).includes(r.knowledge)) throw new IpcValidationError(`knowledge must be ${BUNDLE_KNOWLEDGE_MODES.join(", ")}`)
    return { botId: opaque(r.botId, "botId"), agent: { ownerAccountId: opaque(agent.ownerAccountId, "ownerAccountId"), agentId: opaque(agent.agentId, "agentId") }, memory: r.memory as BundleMemoryChoice, knowledge: r.knowledge as BundleKnowledgeChoice }
  },
  [CHANNELS.bundlesImportPreview]: (raw) => ({ botId: opaque(record(raw, "bundles.importPreview", ["botId"]).botId, "botId") }),
  [CHANNELS.bundlesImportConfirm]: (raw) => {
    const r = record(raw, "bundles.importConfirm", ["handle", "confirm"])
    return { handle: bundleHandle(r.handle), confirm: pattern(r.confirm, "confirm", BUNDLE_CONFIRM) }
  },
  [CHANNELS.bundlesImportCancel]: (raw) => ({ handle: bundleHandle(record(raw, "bundles.importCancel", ["handle"]).handle) }),
  [CHANNELS.changesList]: (raw) => {
    const r = record(raw, "changes.list", ["botId", "state"])
    if (r.state !== undefined && !(CHANGE_STATES as readonly unknown[]).includes(r.state)) throw new IpcValidationError(`state must be ${CHANGE_STATES.join(", ")}`)
    return { botId: opaque(r.botId, "botId"), ...(r.state === undefined ? {} : { state: r.state as ChangeStateName }) }
  },
  [CHANNELS.changesGet]: (raw) => { const r = record(raw, "changes.get", ["botId", "changeId"]); return { botId: opaque(r.botId, "botId"), changeId: opaque(r.changeId, "changeId") } },
  [CHANNELS.changesDecide]: (raw) => {
    const r = record(raw, "changes.decide", ["botId", "changeId", "decision", "digest", "where"])
    if (r.decision !== "approve" && r.decision !== "reject" && r.decision !== "approve_always") throw new IpcValidationError("decision must be approve, reject or approve_always")
    const where = placeChoice(r.where, r.decision)
    return { botId: opaque(r.botId, "botId"), changeId: opaque(r.changeId, "changeId"), decision: r.decision, digest: pattern(r.digest, "digest", CHANGE_DIGEST), ...(where === undefined ? {} : { where }) }
  },
  [CHANNELS.changesUndo]: (raw) => { const r = record(raw, "changes.undo", ["botId", "changeId"]); return { botId: opaque(r.botId, "botId"), changeId: opaque(r.changeId, "changeId") } },
  [CHANNELS.standingList]: (raw) => { const r = record(raw, "standing.list", ["botId"]); return { botId: opaque(r.botId, "botId") } },
  [CHANNELS.standingRevoke]: (raw) => { const r = record(raw, "standing.revoke", ["botId", "approvalId"]); return { botId: opaque(r.botId, "botId"), approvalId: opaque(r.approvalId, "approvalId") } },
  [CHANNELS.standingSetTtl]: (raw) => {
    const r = record(raw, "standing.setTtl", ["botId", "approvalId", "ttlSeconds"])
    // A minute to a year: bounded, whole seconds, or null for "until revoked".
    if (r.ttlSeconds !== null && (typeof r.ttlSeconds !== "number" || !Number.isSafeInteger(r.ttlSeconds) || r.ttlSeconds < 60 || r.ttlSeconds > 31_622_400)) throw new IpcValidationError("ttlSeconds must be null or whole seconds between 60 and 31622400")
    return { botId: opaque(r.botId, "botId"), approvalId: opaque(r.approvalId, "approvalId"), ttlSeconds: r.ttlSeconds }
  },
  [CHANNELS.agentsCreate]: (raw) => {
    const r = record(raw, "agents.create", ["botId", "submission", "name", "purpose", "skills", "model", "thinkingEffort"])
    const name = text(r.name, "name", 120).replace(/\s+/gu, " ").trim()
    if (name === "") throw new IpcValidationError("name must not be empty")
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/u.test(name)) throw new IpcValidationError("name must be a single line of text")
    const purpose = r.purpose === undefined ? "" : text(r.purpose, "purpose", 200, { empty: true }).replace(/\s+/gu, " ").trim()
    return {
      botId: opaque(r.botId, "botId"), submission: pattern(r.submission, "submission", SUBMISSION_ID), name,
      ...(purpose === "" ? {} : { purpose }), skills: skillNames(r.skills), ...(r.model === undefined ? {} : { model: modelId(r.model) }),
      ...(r.thinkingEffort === undefined ? {} : { thinkingEffort: thinkingEffort(r.thinkingEffort) }),
    }
  },
  [CHANNELS.agentsDelete]: (raw) => {
    const r = record(raw, "agents.delete", ["botId", "ref"])
    return { botId: opaque(r.botId, "botId"), ref: pattern(r.ref, "ref", AGENT_REF) }
  },
  [CHANNELS.agentsAttachSkills]: (raw) => {
    const r = record(raw, "agents.attachSkills", ["botId", "ref", "skills"])
    const skills = skillNames(r.skills)
    if (skills.length === 0) throw new IpcValidationError("skills must name at least one skill")
    return { botId: opaque(r.botId, "botId"), ref: pattern(r.ref, "ref", AGENT_REF), skills }
  },
  [CHANNELS.agentsSetIcon]: (raw) => {
    const r = record(raw, "agents.setIcon", ["botId", "ref", "icon"])
    if (r.icon !== null && !isAgentIcon(r.icon)) throw new IpcValidationError("icon must be one of the app's icons, or null")
    return { botId: opaque(r.botId, "botId"), ref: pattern(r.ref, "ref", AGENT_REF), icon: r.icon }
  },
  [CHANNELS.agentsSetModel]: (raw) => {
    const r = record(raw, "agents.setModel", ["botId", "ref", "model"])
    if (!("model" in r)) throw new IpcValidationError("model is required (an id, or null for the default)")
    return { botId: opaque(r.botId, "botId"), ref: pattern(r.ref, "ref", AGENT_REF), model: r.model === null ? null : modelId(r.model) }
  },
  [CHANNELS.agentsSetEffort]: (raw) => {
    const r = record(raw, "agents.setEffort", ["botId", "ref", "effort"])
    if (!("effort" in r)) throw new IpcValidationError("effort is required (a level, auto, or null for the model default)")
    return { botId: opaque(r.botId, "botId"), ref: pattern(r.ref, "ref", AGENT_REF), effort: thinkingEffort(r.effort) }
  },
  [CHANNELS.marketplaceSearch]: (raw) => {
    const input = record(raw, "marketplace.search", ["target", "query", "refresh"])
    if (input.refresh !== undefined && typeof input.refresh !== "boolean") throw new IpcValidationError("refresh must be true or false.")
    return { target: marketplaceTarget(input.target), query: text(input.query, "query", 200, { empty: true }), ...(input.refresh !== undefined && { refresh: input.refresh }) }
  },
  [CHANNELS.marketplaceApply]: (raw) => {
    const input = record(raw, "marketplace.apply", ["target", "revision", "packageId", "entryId", "enable", "importIntoQca"])
    if (typeof input.enable !== "boolean") throw new IpcValidationError("enable must be true or false.")
    if (input.importIntoQca !== undefined && typeof input.importIntoQca !== "boolean") throw new IpcValidationError("importIntoQca must be true or false.")
    return { target: marketplaceTarget(input.target), ...(input.importIntoQca === true && { importIntoQca: true }), enable: input.enable, revision: pattern(input.revision, "revision", /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u),
      packageId: text(input.packageId, "packageId", 180), entryId: text(input.entryId, "entryId", 180) }
  },
  [CHANNELS.skillsList]: (raw) => ({ botId: opaque(record(raw, "skills.list", ["botId"]).botId, "botId") }),
  [CHANNELS.skillsInspect]: (raw) => {
    const r = record(raw, "skills.inspect", ["botId", "name"])
    return { botId: opaque(r.botId, "botId"), name: pattern(r.name, "name", SKILL_NAME) }
  },
  [CHANNELS.skillsAgentList]: (raw) => {
    const r = record(raw, "skills.agentList", ["botId", "agent"])
    return { botId: opaque(r.botId, "botId"), agent: agentRefOf(r.agent, "agent") }
  },
  [CHANNELS.skillsInstall]: (raw) => parseSkillInstallInput(raw),
  [CHANNELS.skillsPickLocal]: (raw) => {
    const r = record(raw, "skills.pickLocal", ["botId", "target", "force"])
    if (r.force !== undefined && typeof r.force !== "boolean") throw new IpcValidationError("force must be true or false")
    return { botId: opaque(r.botId, "botId"), target: parseSkillInstallTarget(r.target), ...(r.force === undefined ? {} : { force: r.force }) }
  },
  [CHANNELS.skillsUpdate]: (raw) => {
    const r = record(raw, "skills.update", ["botId", "name"])
    return { botId: opaque(r.botId, "botId"), name: pattern(r.name, "name", SKILL_NAME) }
  },
  [CHANNELS.skillsRemove]: (raw) => {
    const r = record(raw, "skills.remove", ["botId", "name"])
    return { botId: opaque(r.botId, "botId"), name: pattern(r.name, "name", SKILL_NAME) }
  },
  [CHANNELS.skillsDetach]: (raw) => {
    const r = record(raw, "skills.detach", ["botId", "ref", "skills"])
    const skills = skillNames(r.skills)
    if (skills.length === 0) throw new IpcValidationError("skills must list at least one skill")
    return { botId: opaque(r.botId, "botId"), ref: pattern(r.ref, "ref", AGENT_REF), skills }
  },
  [CHANNELS.skillsRemoveFromAgent]: (raw) => {
    const r = record(raw, "skills.removeFromAgent", ["botId", "ref", "name"])
    return { botId: opaque(r.botId, "botId"), ref: pattern(r.ref, "ref", AGENT_REF), name: pattern(r.name, "name", SKILL_NAME) }
  },
  [CHANNELS.skillsSourceHosts]: (raw) => ({ botId: opaque(record(raw, "skills.sourceHosts", ["botId"]).botId, "botId") }),
  [CHANNELS.skillsSetSourceHosts]: (raw) => {
    const r = record(raw, "skills.setSourceHosts", ["botId", "hosts"])
    if (!Array.isArray(r.hosts) || r.hosts.length > 32) throw new IpcValidationError("hosts must be a list of at most 32 hostnames")
    const hosts = r.hosts.map((item) => {
      const h = text(item, "hosts[]", 253).trim().toLowerCase()
      if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/u.test(h)) {
        throw new IpcValidationError(`Invalid hostname: ${h}`)
      }
      return h
    })
    return { botId: opaque(r.botId, "botId"), hosts: [...new Set(hosts)] }
  },
  [CHANNELS.mcpList]: (raw) => ({ botId: opaque(record(raw, "mcp.list", ["botId"]).botId, "botId") }),
  [CHANNELS.mcpTest]: (raw) => {
    const r = record(raw, "mcp.test", ["botId", "serverId"])
    return { botId: opaque(r.botId, "botId"), serverId: pattern(r.serverId, "serverId", MCP_SERVER_ID) }
  },
  [CHANNELS.mcpAdd]: (raw) => parseMcpAddInput(raw),
  [CHANNELS.mcpUpdate]: (raw) => {
    const r = record(raw, "mcp.update", ["botId", "serverId", "label", "readOnly", "trusted", "allowPrivate", "timeoutMs"])
    const botId = opaque(r.botId, "botId")
    const serverId = pattern(r.serverId, "serverId", MCP_SERVER_ID)
    const label = r.label === undefined ? undefined : text(r.label, "label", 200).trim()
    if (r.readOnly !== undefined && typeof r.readOnly !== "boolean") throw new IpcValidationError("readOnly must be true or false")
    if (r.trusted !== undefined && typeof r.trusted !== "boolean") throw new IpcValidationError("trusted must be true or false")
    if (r.allowPrivate !== undefined && typeof r.allowPrivate !== "boolean") throw new IpcValidationError("allowPrivate must be true or false")
    const timeoutMs = r.timeoutMs === undefined ? undefined : boundedInt(r.timeoutMs, "timeoutMs", 1_000, 300_000)
    return {
      botId, serverId,
      ...(label === undefined ? {} : { label }),
      ...(r.readOnly === undefined ? {} : { readOnly: r.readOnly }),
      ...(r.trusted === undefined ? {} : { trusted: r.trusted }),
      ...(r.allowPrivate === undefined ? {} : { allowPrivate: r.allowPrivate }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    }
  },
  [CHANNELS.mcpRotateCredentials]: (raw) => {
    const r = record(raw, "mcp.rotateCredentials", ["botId", "serverId"])
    return { botId: opaque(r.botId, "botId"), serverId: pattern(r.serverId, "serverId", MCP_SERVER_ID) }
  },
  [CHANNELS.mcpRemove]: (raw) => {
    const r = record(raw, "mcp.remove", ["botId", "serverId"])
    return { botId: opaque(r.botId, "botId"), serverId: pattern(r.serverId, "serverId", MCP_SERVER_ID) }
  },
  [CHANNELS.mcpSetMounts]: (raw) => {
    const r = record(raw, "mcp.setMounts", ["botId", "serverId", "agentRefs"])
    if (!Array.isArray(r.agentRefs) || r.agentRefs.length > 200) throw new IpcValidationError("agentRefs must be a list of Agent references")
    return {
      botId: opaque(r.botId, "botId"),
      serverId: pattern(r.serverId, "serverId", MCP_SERVER_ID),
      agentRefs: [...new Set(r.agentRefs.map(item => pattern(item, "agentRefs[]", AGENT_REF)))],
    }
  },
  [CHANNELS.onboardingList]: nothing,
  [CHANNELS.onboardingSet]: (raw) => {
    const r = record(raw, "onboarding.set", ["conversationId", "on"])
    if (typeof r.on !== "boolean") throw new IpcValidationError("on must be true or false")
    return { conversationId: pattern(r.conversationId, "conversationId", CONVERSATION_ID), on: r.on }
  },
  [CHANNELS.modelsSpec]: (raw) => ({ botId: opaque(record(raw, "models.spec", ["botId"]).botId, "botId") }),
  [CHANNELS.modelsDiscover]: () => undefined,
  [CHANNELS.modelsDiscoverProvider]: (raw) => {
    const r = record(raw, "models.discoverProvider", ["baseUrl", "apiFormat", "apiKey"])
    const baseUrl = text(r.baseUrl, "baseUrl", LIMITS.url).trim()
    let parsed: URL
    try { parsed = new URL(baseUrl) } catch { throw new IpcValidationError("baseUrl must be a valid http or https URL") }
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username !== "" || parsed.password !== "" || parsed.hash !== "") {
      throw new IpcValidationError("baseUrl must be http or https without credentials or fragment")
    }
    const apiFormat = r.apiFormat === undefined ? undefined : text(r.apiFormat, "apiFormat", 64).trim()
    const apiKey = r.apiKey === undefined ? undefined : text(r.apiKey, "apiKey", 512).trim()
    return { baseUrl, ...(apiFormat === undefined || apiFormat === "" ? {} : { apiFormat }), ...(apiKey === undefined || apiKey === "" ? {} : { apiKey }) }
  },
  [CHANNELS.modelsUseLocal]: (raw) => {
    const { service, model } = record(raw, "models.useLocal", ["service", "model"])
    if (service !== "ollama" && service !== "lm-studio") throw new IpcValidationError("Unknown local model service.")
    return { service, model: text(model, "model", 200) }
  },
  [CHANNELS.modelsAdd]: (raw) => { const r = record(raw, "models.add", ["botId", "values"]); return { botId: opaque(r.botId, "botId"), values: modelValues(r.values) } },
  [CHANNELS.modelsConnectTOne]: (raw) => ({ botId: opaque(record(raw, "models.connectTOne", ["botId"]).botId, "botId") }),
  [CHANNELS.modelsList]: (raw) => ({ botId: opaque(record(raw, "models.list", ["botId"]).botId, "botId") }),
  [CHANNELS.modelsSetDefault]: (raw) => {
    const r = record(raw, "models.setDefault", ["botId", "modelId"])
    return { botId: opaque(r.botId, "botId"), modelId: text(r.modelId, "modelId", 200).trim() }
  },
  [CHANNELS.providersList]: (raw) => ({ botId: opaque(record(raw, "providers.list", ["botId"]).botId, "botId") }),
  [CHANNELS.providersDiscover]: (raw) => {
    const r = record(raw, "providers.discover", ["botId", "providerId"])
    return { botId: opaque(r.botId, "botId"), providerId: text(r.providerId, "providerId", 128).trim() }
  },
  [CHANNELS.providersUpdate]: (raw) => {
    const r = record(raw, "providers.update", ["botId", "providerId", "label", "baseUrl", "apiFormat", "models", "sharedModels", "modelCapabilities", "revision"])
    const botId = opaque(r.botId, "botId")
    const providerId = text(r.providerId, "providerId", 128).trim()
    const label = text(r.label, "label", 120).trim()
    const baseUrl = text(r.baseUrl, "baseUrl", LIMITS.url).trim()
    if (r.apiFormat !== "openai" && r.apiFormat !== "openai-responses" && r.apiFormat !== "anthropic") throw new IpcValidationError("apiFormat must be openai, openai-responses, or anthropic")
    if (!Array.isArray(r.models) || r.models.length === 0 || r.models.length > 64) throw new IpcValidationError("models must be a non-empty list of up to 64 model ids")
    const models = r.models.map((item, idx) => text(item, `models[${idx}]`, 200).trim())
    const sharedModels = r.sharedModels === undefined ? undefined : (Array.isArray(r.sharedModels) && r.sharedModels.length <= 64 ? r.sharedModels.map((item, idx) => text(item, `sharedModels[${idx}]`, 200).trim()) : (() => { throw new IpcValidationError("sharedModels must be a list of up to 64 model ids") })())
    let modelCapabilities: import("./model.ts").DeclaredModelCapabilities | undefined
    if (r.modelCapabilities !== undefined) {
      if (typeof r.modelCapabilities !== "object" || r.modelCapabilities === null || Array.isArray(r.modelCapabilities)) throw new IpcValidationError("modelCapabilities must be an object")
      const entries = Object.entries(r.modelCapabilities as Record<string, unknown>)
      if (entries.length > 128) throw new IpcValidationError("modelCapabilities accepts at most 128 models")
      modelCapabilities = {}
      for (const [modelName, rawCap] of entries) {
        const cleanModel = text(modelName, "modelCapabilities key", 200).trim()
        const capObj = record(rawCap, `modelCapabilities[${cleanModel}]`, ["imageInput", "pdfInput", "contextWindow"])
        const out: { imageInput?: boolean; pdfInput?: boolean; contextWindow?: number } = {}
        if (capObj.imageInput !== undefined) {
          if (typeof capObj.imageInput !== "boolean") throw new IpcValidationError("imageInput must be a boolean")
          out.imageInput = capObj.imageInput
        }
        if (capObj.pdfInput !== undefined) {
          if (typeof capObj.pdfInput !== "boolean") throw new IpcValidationError("pdfInput must be a boolean")
          out.pdfInput = capObj.pdfInput
        }
        if (capObj.contextWindow !== undefined) {
          if (typeof capObj.contextWindow !== "number" || !Number.isSafeInteger(capObj.contextWindow) || capObj.contextWindow < CONTEXT_WINDOW_MIN_TOKENS || capObj.contextWindow > CONTEXT_WINDOW_MAX_TOKENS) {
            throw new IpcValidationError(`contextWindow must be an integer between ${CONTEXT_WINDOW_MIN_TOKENS} and ${CONTEXT_WINDOW_MAX_TOKENS}`)
          }
          out.contextWindow = capObj.contextWindow
        }
        if (Object.keys(out).length > 0) modelCapabilities[cleanModel] = out
      }
    }
    const revision = r.revision === undefined ? undefined : (typeof r.revision === "number" && Number.isSafeInteger(r.revision) && r.revision >= 1 ? r.revision : (() => { throw new IpcValidationError("revision must be a positive integer") })())
    return {
      botId, providerId, label, baseUrl, apiFormat: r.apiFormat, models,
      ...(sharedModels === undefined ? {} : { sharedModels }),
      ...(modelCapabilities === undefined ? {} : { modelCapabilities }),
      ...(revision === undefined ? {} : { revision }),
    }
  },
  [CHANNELS.providersRotateKey]: (raw) => {
    const r = record(raw, "providers.rotateKey", ["botId", "providerId", "revision"])
    const revision = r.revision === undefined ? undefined : (typeof r.revision === "number" && Number.isSafeInteger(r.revision) && r.revision >= 1 ? r.revision : (() => { throw new IpcValidationError("revision must be a positive integer") })())
    return { botId: opaque(r.botId, "botId"), providerId: text(r.providerId, "providerId", 128).trim(), ...(revision === undefined ? {} : { revision }) }
  },
  [CHANNELS.providersRemove]: (raw) => {
    const r = record(raw, "providers.remove", ["botId", "providerId", "revision"])
    const revision = r.revision === undefined ? undefined : (typeof r.revision === "number" && Number.isSafeInteger(r.revision) && r.revision >= 1 ? r.revision : (() => { throw new IpcValidationError("revision must be a positive integer") })())
    return { botId: opaque(r.botId, "botId"), providerId: text(r.providerId, "providerId", 128).trim(), ...(revision === undefined ? {} : { revision }) }
  },
  [CHANNELS.voiceList]: nothing,
  [CHANNELS.voiceSave]: (raw) => {
    const r = record(raw, "voice.save", ["id", "label", "protocol", "url", "models", "voice", "from"])
    const from = r.from === undefined ? undefined : record(r.from, "voice.save.from", ["botId", "providerId"])
    const protocol = VOICE_PROTOCOLS.find((name) => name === r.protocol)
    if (protocol === undefined) throw new IpcValidationError(`protocol must be one of ${VOICE_PROTOCOLS.join(", ")}`)
    if (!Array.isArray(r.models) || r.models.length === 0 || r.models.length > VOICE_LIMITS.models) throw new IpcValidationError(`models must be a list of 1 to ${VOICE_LIMITS.models} model ids`)
    return {
      ...(from === undefined ? {} : { from: { botId: opaque(from.botId, "from.botId"), providerId: text(from.providerId, "from.providerId", 128) } }),
      ...(r.id === undefined ? {} : { id: pattern(r.id, "id", VOICE_ID) }), protocol, label: text(r.label, "label", VOICE_LIMITS.label), url: text(r.url, "url", VOICE_LIMITS.url),
      models: r.models.map((model, index) => text(model, `models[${index}]`, VOICE_LIMITS.model)), voice: text(r.voice, "voice", VOICE_LIMITS.voice),
    }
  },
  [CHANNELS.voiceKey]: (raw) => ({ id: pattern(record(raw, "voice.key", ["id"]).id, "id", VOICE_ID) }),
  [CHANNELS.voiceRemove]: (raw) => ({ id: pattern(record(raw, "voice.remove", ["id"]).id, "id", VOICE_ID) }),
  [CHANNELS.voiceDefault]: (raw) => { const r = record(raw, "voice.default", ["id", "model"]); return { id: pattern(r.id, "id", VOICE_ID), model: text(r.model, "model", VOICE_LIMITS.model) } },
  [CHANNELS.voiceRefreshModels]: (raw) => ({ id: pattern(record(raw, "voice.refresh_models", ["id"]).id, "id", VOICE_ID) }),
  [CHANNELS.voiceStart]: (raw) => { const r = record(raw, "voice.start", ["agentName", "recap"]); return { agentName: text(r.agentName, "agentName", 200), recap: text(r.recap, "recap", VOICE_LIMITS.recap, { empty: true }) } },
  [CHANNELS.voiceAudio]: (raw) => {
    const r = record(raw, "voice.audio", ["callId", "pcm"])
    const pcm = text(r.pcm, "pcm", VOICE_LIMITS.pcm)
    if (!VOICE_PCM.test(pcm)) throw new IpcValidationError("pcm must be base64")
    return { callId: pattern(r.callId, "callId", VOICE_ID), pcm }
  },
  [CHANNELS.voicePlayed]: (raw) => { const r = record(raw, "voice.played", ["callId", "itemId", "ms"]); return { callId: pattern(r.callId, "callId", VOICE_ID), itemId: pattern(r.itemId, "itemId", VOICE_ITEM_ID), ms: boundedInt(r.ms, "ms", 0, 3_600_000) } },
  [CHANNELS.voiceAnswer]: (raw) => { const r = record(raw, "voice.answer", ["callId", "askId", "text"]); return { callId: pattern(r.callId, "callId", VOICE_ID), askId: pattern(r.askId, "askId", VOICE_ITEM_ID), text: text(r.text, "text", VOICE_LIMITS.answer) } },
  [CHANNELS.voiceStop]: (raw) => ({ callId: pattern(record(raw, "voice.stop", ["callId"]).callId, "callId", VOICE_ID) }),
  [CHANNELS.imagegenList]: (raw) => ({ botId: opaque(record(raw, "imagegen.list", ["botId"]).botId, "botId") }),
  [CHANNELS.imagegenAdd]: (raw) => {
    const r = record(raw, "imagegen.add", ["botId", "providerId", "label", "adapter", "baseUrl", "models", "defaultModel", "size", "quality", "watermark", "setDefault"])
    const botId = opaque(r.botId, "botId")
    const providerId = text(r.providerId, "providerId", 128).trim()
    const label = text(r.label, "label", 200).trim()
    if (r.adapter !== "openai" && r.adapter !== "bailian" && r.adapter !== "gemini" && r.adapter !== "qwen-image-chat") throw new IpcValidationError("adapter must be openai, bailian, gemini, or qwen-image-chat")
    const baseUrl = text(r.baseUrl, "baseUrl", LIMITS.url).trim()
    if (!Array.isArray(r.models) || r.models.length === 0 || r.models.length > 64) throw new IpcValidationError("models must be a non-empty list of up to 64 model ids")
    const models = r.models.map((item, idx) => text(item, `models[${idx}]`, 200).trim())
    const defaultModel = r.defaultModel === undefined ? undefined : text(r.defaultModel, "defaultModel", 200).trim()
    const size = r.size === undefined ? undefined : text(r.size, "size", 32).trim()
    let quality: ImagegenQuality | undefined
    if (r.quality !== undefined) {
      if (r.quality !== "auto" && r.quality !== "fast" && r.quality !== "standard" && r.quality !== "high") throw new IpcValidationError("quality must be auto, fast, standard, or high")
      quality = r.quality
    }
    if (r.watermark !== undefined && typeof r.watermark !== "boolean") throw new IpcValidationError("watermark must be a boolean")
    if (r.setDefault !== undefined && typeof r.setDefault !== "boolean") throw new IpcValidationError("setDefault must be a boolean")
    return {
      botId, providerId, label, adapter: r.adapter, baseUrl, models,
      ...(defaultModel === undefined ? {} : { defaultModel }),
      ...(size === undefined ? {} : { size }),
      ...(quality === undefined ? {} : { quality }),
      ...(r.watermark === undefined ? {} : { watermark: r.watermark }),
      ...(r.setDefault === undefined ? {} : { setDefault: r.setDefault }),
    }
  },
  [CHANNELS.imagegenUpdate]: (raw) => {
    const r = record(raw, "imagegen.update", ["botId", "providerId", "keyProviderId", "label", "adapter", "baseUrl", "models", "defaultModel", "size", "quality", "watermark", "setDefault", "revision"])
    const botId = opaque(r.botId, "botId")
    const providerId = text(r.providerId, "providerId", 128).trim()
    const label = r.label === undefined ? undefined : text(r.label, "label", 200).trim()
    let adapter: ImagegenAdapterKind | undefined
    if (r.adapter !== undefined) {
      if (r.adapter !== "openai" && r.adapter !== "bailian" && r.adapter !== "gemini" && r.adapter !== "qwen-image-chat") throw new IpcValidationError("adapter must be openai, bailian, gemini, or qwen-image-chat")
      adapter = r.adapter
    }
    const baseUrl = r.baseUrl === undefined ? undefined : text(r.baseUrl, "baseUrl", LIMITS.url).trim()
    let models: string[] | undefined
    if (r.models !== undefined) {
      if (!Array.isArray(r.models) || r.models.length === 0 || r.models.length > 64) throw new IpcValidationError("models must be a non-empty list of up to 64 model ids")
      models = r.models.map((item, idx) => text(item, `models[${idx}]`, 200).trim())
    }
    const defaultModel = r.defaultModel === undefined ? undefined : text(r.defaultModel, "defaultModel", 200).trim()
    const size = r.size === undefined ? undefined : text(r.size, "size", 32).trim()
    let quality: ImagegenQuality | undefined
    if (r.quality !== undefined) {
      if (r.quality !== "auto" && r.quality !== "fast" && r.quality !== "standard" && r.quality !== "high") throw new IpcValidationError("quality must be auto, fast, standard, or high")
      quality = r.quality
    }
    if (r.watermark !== undefined && typeof r.watermark !== "boolean") throw new IpcValidationError("watermark must be a boolean")
    if (r.setDefault !== undefined && typeof r.setDefault !== "boolean") throw new IpcValidationError("setDefault must be a boolean")
    const revision = r.revision === undefined ? undefined : (typeof r.revision === "number" && Number.isSafeInteger(r.revision) && r.revision >= 1 ? r.revision : (() => { throw new IpcValidationError("revision must be a positive integer") })())
    return {
      botId, providerId,
      ...(r.keyProviderId === undefined ? {} : { keyProviderId: text(r.keyProviderId, "keyProviderId", 128).trim() }),
      ...(label === undefined ? {} : { label }),
      ...(adapter === undefined ? {} : { adapter }),
      ...(baseUrl === undefined ? {} : { baseUrl }),
      ...(models === undefined ? {} : { models }),
      ...(defaultModel === undefined ? {} : { defaultModel }),
      ...(size === undefined ? {} : { size }),
      ...(quality === undefined ? {} : { quality }),
      ...(r.watermark === undefined ? {} : { watermark: r.watermark }),
      ...(r.setDefault === undefined ? {} : { setDefault: r.setDefault }),
      ...(revision === undefined ? {} : { revision }),
    }
  },
  [CHANNELS.imagegenRotateKey]: (raw) => {
    const r = record(raw, "imagegen.rotateKey", ["botId", "providerId", "revision"])
    const revision = r.revision === undefined ? undefined : (typeof r.revision === "number" && Number.isSafeInteger(r.revision) && r.revision >= 1 ? r.revision : (() => { throw new IpcValidationError("revision must be a positive integer") })())
    return { botId: opaque(r.botId, "botId"), providerId: text(r.providerId, "providerId", 128).trim(), ...(revision === undefined ? {} : { revision }) }
  },
  [CHANNELS.imagegenRemove]: (raw) => {
    const r = record(raw, "imagegen.remove", ["botId", "providerId", "revision"])
    const revision = r.revision === undefined ? undefined : (typeof r.revision === "number" && Number.isSafeInteger(r.revision) && r.revision >= 1 ? r.revision : (() => { throw new IpcValidationError("revision must be a positive integer") })())
    return { botId: opaque(r.botId, "botId"), providerId: text(r.providerId, "providerId", 128).trim(), ...(revision === undefined ? {} : { revision }) }
  },
  [CHANNELS.imagegenSetDefault]: (raw) => {
    const r = record(raw, "imagegen.setDefault", ["botId", "providerId", "model"])
    const providerId = r.providerId === undefined ? undefined : text(r.providerId, "providerId", 128).trim()
    const model = r.model === undefined ? undefined : text(r.model, "model", 200).trim()
    return { botId: opaque(r.botId, "botId"), ...(providerId === undefined ? {} : { providerId }), ...(model === undefined ? {} : { model }) }
  },
  [CHANNELS.schedulesList]: (raw) => {
    const r = record(raw, "schedules.list", ["botId", "agentId"])
    return { botId: opaque(r.botId, "botId"), ...(r.agentId === undefined ? {} : { agentId: opaque(r.agentId, "agentId") }) }
  },
  [CHANNELS.watchesList]: (raw) => {
    const r = record(raw, "watches.list", ["botId", "agentId", "status"])
    let status: "active" | "all" | undefined
    if (r.status !== undefined) {
      if (r.status !== "active" && r.status !== "all") throw new IpcValidationError("status must be active or all.")
      status = r.status
    }
    return { botId: opaque(r.botId, "botId"), ...(r.agentId === undefined ? {} : { agentId: opaque(r.agentId, "agentId") }), ...(status === undefined ? {} : { status }) }
  },
  [CHANNELS.watchesCheck]: (raw) => {
    const r = record(raw, "watches.check", ["botId", "watchId"])
    return { botId: opaque(r.botId, "botId"), watchId: opaque(r.watchId, "watchId") }
  },
  [CHANNELS.watchesCancel]: (raw) => {
    const r = record(raw, "watches.cancel", ["botId", "watchId"])
    return { botId: opaque(r.botId, "botId"), watchId: opaque(r.watchId, "watchId") }
  },
  [CHANNELS.dingTalkRobots]: (raw) => ({ botId: opaque(record(raw, "dingTalk.robots", ["botId"]).botId, "botId") }),
  [CHANNELS.dingTalkRobotChat]: (raw) => robotChat(raw, "dingTalk.robotChat"),
  [CHANNELS.dingTalkRobotChatClear]: (raw) => robotChat(raw, "dingTalk.robotChatClear"),
  [CHANNELS.dingTalkDuties]: (raw) => {
    const r = record(raw, "dingTalk.duties", ["botId", "ownerAccountId", "agentId", "action"])
    const botId = opaque(r.botId, "botId"), ownerAccountId = opaque(r.ownerAccountId, "ownerAccountId"), agentId = opaque(r.agentId, "agentId")
    if ([ownerAccountId, agentId].some(id => id === "." || id === "..")) throw new IpcValidationError("Invalid Agent reference.")
    try { return { botId, ownerAccountId, agentId, action: readDutyAction(r.action) } }
    catch (error) { throw new IpcValidationError(error instanceof Error ? error.message : "Invalid group duty action.") }
  },
  [CHANNELS.twinDraftsList]: (raw) => {
    const r = record(raw, "twinDrafts.list", ["botId", "status"])
    const VALID = new Set(["pending", "awaiting_approval", "sending", "accepted", "sent", "rejected", "cancelled", "expired", "failed", "unknown"])
    let status: TwinDraftStatusView | undefined
    if (r.status !== undefined) {
      if (typeof r.status !== "string" || !VALID.has(r.status)) throw new IpcValidationError("Invalid twin draft status.")
      status = r.status as TwinDraftStatusView
    }
    return { botId: opaque(r.botId, "botId"), ...(status === undefined ? {} : { status }) }
  },
  [CHANNELS.twinDraftsDecide]: (raw) => {
    const r = record(raw, "twinDrafts.decide", ["botId", "draftId", "revision", "digest", "decision", "text"])
    const botId = opaque(r.botId, "botId")
    const draftId = opaque(r.draftId, "draftId")
    const rev = revision(r.revision)
    if (typeof r.digest !== "string" || !/^[a-f0-9]{64}$/u.test(r.digest)) throw new IpcValidationError("Invalid draft digest.")
    if (r.decision !== "approve" && r.decision !== "reject") throw new IpcValidationError("decision must be approve or reject.")
    let editedText: string | undefined
    if (r.text !== undefined) {
      if (typeof r.text !== "string" || r.text.trim() === "" || r.text.length > 40_000) throw new IpcValidationError("Edited draft text must be 1..40000 non-blank characters.")
      editedText = r.text
    }
    return { botId, draftId, revision: rev, digest: r.digest, decision: r.decision, ...(editedText === undefined ? {} : { text: editedText }) }
  },
  [CHANNELS.schedule]: (raw) => {
    const r = record(raw, "schedules.manage", ["botId", "agentId", "operation", "scheduleId", "revision", "enabled", "idempotencyKey", "message", "schedule"])
    const target = { botId: opaque(r.botId, "botId"), agentId: opaque(r.agentId, "agentId") }
    const operation = r.operation
    const timing = (value: unknown): import("./model.ts").ScheduleTiming => {
      const fields = record(value, "schedule", ["kind", "timezone", "at", "everySeconds", "startAt", "time", "daysOfWeek"])
      const timezone = text(fields.timezone, "schedule.timezone", 128)
      if (fields.kind === "once") return { kind: "once", timezone, at: text(fields.at, "schedule.at", 64) }
      if (fields.kind === "interval") {
        if (typeof fields.everySeconds !== "number" || !Number.isSafeInteger(fields.everySeconds) || fields.everySeconds < 900) throw new IpcValidationError("schedule.everySeconds must be at least 900")
        return { kind: "interval", timezone, everySeconds: fields.everySeconds, ...(fields.startAt === undefined ? {} : { startAt: text(fields.startAt, "schedule.startAt", 64) }) }
      }
      if (fields.kind !== "daily" && fields.kind !== "weekly") throw new IpcValidationError("schedule.kind must be once, interval, daily or weekly")
      const time = text(fields.time, "schedule.time", 8)
      if (fields.kind === "daily") return { kind: "daily", timezone, time }
      if (!Array.isArray(fields.daysOfWeek) || fields.daysOfWeek.length < 1 || fields.daysOfWeek.length > 7 || fields.daysOfWeek.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) throw new IpcValidationError("schedule.daysOfWeek must contain weekdays 0 through 6")
      return { kind: "weekly", timezone, time, daysOfWeek: fields.daysOfWeek }
    }
    if (operation === "create") return { ...target, operation, idempotencyKey: opaque(r.idempotencyKey, "idempotencyKey"), message: text(r.message, "message", LIMITS.input), schedule: timing(r.schedule) }
    const scheduleId = opaque(r.scheduleId, "scheduleId")
    if (operation === "get") return { ...target, operation, scheduleId }
    const version = revision(r.revision)
    if (operation === "delete") return { ...target, operation, scheduleId, revision: version }
    if (operation === "update") return { ...target, operation, scheduleId, revision: version, message: text(r.message, "message", LIMITS.input), ...(r.schedule === undefined ? {} : { schedule: timing(r.schedule) }) }
    if (operation === "set_enabled" && typeof r.enabled === "boolean") return { ...target, operation, scheduleId, revision: version, enabled: r.enabled }
    throw new IpcValidationError("Invalid schedule operation or enabled value")
  },
  [CHANNELS.mcpOAuthStart]: (raw) => {
    const r = record(raw, "mcp.oauthStart", ["botId", "serverId"])
    return { botId: opaque(r.botId, "botId"), serverId: pattern(r.serverId, "serverId", MCP_SERVER_ID) }
  },
  [CHANNELS.mcpOAuthStatus]: (raw) => {
    const r = record(raw, "mcp.oauthStatus", ["botId", "serverId"])
    return { botId: opaque(r.botId, "botId"), serverId: pattern(r.serverId, "serverId", MCP_SERVER_ID) }
  },
  [CHANNELS.secureOpen]: (raw) => { const r = record(raw, "secure.open", ["botId", "changeId"]); return { botId: opaque(r.botId, "botId"), changeId: opaque(r.changeId, "changeId") } },
  [CHANNELS.secureRequest]: nothing,
  [CHANNELS.secureSubmit]: (raw) => { const r = record(raw, "secure.submit", ["requestId", "values"]); return { requestId: pattern(r.requestId, "requestId", SECURE_REQUEST_ID), values: secretValues(r.values) } },
  [CHANNELS.secureCancel]: (raw) => ({ requestId: pattern(record(raw, "secure.cancel", ["requestId"]).requestId, "requestId", SECURE_REQUEST_ID) }),
  [CHANNELS.secureChooseFile]: (raw) => fileField(raw, "secure.chooseFile"),
  [CHANNELS.secureClearFile]: (raw) => fileField(raw, "secure.clearFile"),
  [CHANNELS.imeAsset]: (raw) => {
    const name = record(raw, "ime.asset", ["name"]).name
    if (typeof name !== "string" || !(IME_ASSET_NAMES as readonly string[]).includes(name)) throw new IpcValidationError(`name must be ${IME_ASSET_NAMES.join(", ")}`)
    return { name: name as ImeAssetName }
  },
  [CHANNELS.groupsList]: (raw) => { if (raw !== undefined) throw new IpcValidationError("groups.list takes no payload"); return undefined },
  [CHANNELS.groupsGet]: (raw) => { const r = record(raw, "groups.get", ["botId", "groupId"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId) } },
  [CHANNELS.groupsCreate]: (raw) => {
    const r = record(raw, "groups.create", ["botId", "name", "agents", "routing"])
    return { botId: opaque(r.botId, "botId"), name: groupName(r.name), agents: agentRefs(r.agents, "agents", GROUP_LIMITS.agentsPerRequest, 0), ...(r.routing === undefined ? {} : { routing: groupRouting(r.routing) }) }
  },
  [CHANNELS.groupsUpdate]: (raw) => {
    const r = record(raw, "groups.update", ["botId", "groupId", "name", "routing", "waitSeconds", "files"])
    if (r.name === undefined && r.routing === undefined && r.waitSeconds === undefined && r.files === undefined) throw new IpcValidationError("groups.update: nothing to change")
    if (r.waitSeconds !== undefined && (typeof r.waitSeconds !== "number" || !Number.isSafeInteger(r.waitSeconds) || r.waitSeconds < WAIT_SECONDS.min || r.waitSeconds > WAIT_SECONDS.max)) throw new IpcValidationError(`waitSeconds must be a whole number from ${WAIT_SECONDS.min} to ${WAIT_SECONDS.max}`)
    return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), ...(r.name === undefined ? {} : { name: groupName(r.name) }), ...(r.routing === undefined ? {} : { routing: groupRouting(r.routing) }), ...(r.waitSeconds === undefined ? {} : { waitSeconds: r.waitSeconds as number }), ...(r.files === undefined ? {} : { files: filesPatch(r.files) }) }
  },
  [CHANNELS.groupsDelete]: (raw) => { const r = record(raw, "groups.delete", ["botId", "groupId"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId) } },
  [CHANNELS.groupsMembersAdd]: (raw) => {
    const r = record(raw, "groups.members.add", ["botId", "groupId", "agents"])
    return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), agents: agentRefs(r.agents, "agents", GROUP_LIMITS.agentsPerRequest) }
  },
  [CHANNELS.groupsMembersRemove]: (raw) => {
    const r = record(raw, "groups.members.remove", ["botId", "groupId", "agent"])
    return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), agent: agentRefOf(r.agent, "agent") }
  },
  [CHANNELS.groupsPost]: (raw) => {
    const r = record(raw, "groups.post", ["botId", "groupId", "eventId", "text", "mentions", "replyTo", "attachments"])
    const attachments = r.attachments === undefined ? undefined : handleList(r.attachments, "attachments", ATTACH_LIMITS.perMessage)
    return {
      botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), eventId: pattern(r.eventId, "eventId", GROUP_EVENT_ID), text: groupText(r.text, { empty: attachments !== undefined && attachments.length > 0 }),
      ...(attachments === undefined || attachments.length === 0 ? {} : { attachments }),
      ...(r.mentions === undefined ? {} : { mentions: agentRefs(r.mentions, "mentions", GROUP_LIMITS.mentions, 0) }),
      ...(r.replyTo === undefined ? {} : { replyTo: pattern(r.replyTo, "replyTo", GROUP_EVENT_ID) }),
    }
  },
  [CHANNELS.groupsHistory]: (raw) => {
    const r = record(raw, "groups.history", ["botId", "groupId", "after", "before", "limit"])
    if (r.after !== undefined && r.before !== undefined) throw new IpcValidationError("groups.history takes after or before, not both")
    if (r.limit !== undefined && (typeof r.limit !== "number" || !Number.isSafeInteger(r.limit) || r.limit < 1 || r.limit > GROUP_LIMITS.page)) throw new IpcValidationError(`limit must be 1 to ${GROUP_LIMITS.page}`)
    return {
      botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId),
      ...(r.after === undefined ? {} : { after: seqNumber(r.after, "after") }), ...(r.before === undefined ? {} : { before: seqNumber(r.before, "before") }),
      ...(r.limit === undefined ? {} : { limit: r.limit as number }),
    }
  },
  [CHANNELS.groupsRead]: (raw) => { const r = record(raw, "groups.read", ["botId", "groupId", "seq"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), seq: seqNumber(r.seq, "seq") } },
  [CHANNELS.groupsOpen]: (raw) => {
    const r = record(raw, "groups.open", ["botId", "groupId", "after"])
    return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), ...(r.after === undefined ? {} : { after: seqNumber(r.after, "after") }) }
  },
  [CHANNELS.groupsClose]: (raw) => { const r = record(raw, "groups.close", ["botId", "groupId"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId) } },
  [CHANNELS.groupsLinks]: (raw) => { if (raw !== undefined) throw new IpcValidationError("groups.links takes no payload"); return undefined },
  [CHANNELS.groupsMove]: (raw) => { const r = record(raw, "groups.move", ["groupId", "to"]); return { groupId: groupId(r.groupId), to: opaque(r.to, "to") } },
  [CHANNELS.groupsTakeover]: (raw) => { const r = record(raw, "groups.takeover", ["groupId", "to"]); return { groupId: groupId(r.groupId), to: opaque(r.to, "to") } },
  [CHANNELS.groupsStop]: (raw) => { const r = record(raw, "groups.stop", ["botId", "groupId"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId) } },
  [CHANNELS.groupsWithdraw]: (raw) => { const r = record(raw, "groups.withdraw", ["botId", "groupId", "eventId"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), eventId: pattern(r.eventId, "eventId", GROUP_EVENT_ID) } },
  [CHANNELS.contactsList]: (raw) => { if (raw !== undefined) throw new IpcValidationError("contacts.list takes no payload"); return undefined },
  [CHANNELS.contactsSync]: (raw) => { if (raw !== undefined) throw new IpcValidationError("contacts.sync takes no payload"); return undefined },
  [CHANNELS.contactsAccept]: (raw) => ({ contactId: pattern(record(raw, "contacts.accept", ["contactId"]).contactId, "contactId", CONTACT_ID) }),
  [CHANNELS.contactsDecline]: (raw) => ({ contactId: pattern(record(raw, "contacts.decline", ["contactId"]).contactId, "contactId", CONTACT_ID) }),
  [CHANNELS.contactsRemove]: (raw) => ({ contactId: pattern(record(raw, "contacts.remove", ["contactId"]).contactId, "contactId", CONTACT_ID) }),
  [CHANNELS.contactsCardCreate]: (raw) => {
    const r = record(raw, "contacts.card.create", ["note", "expiresInDays", "reusable", "rotate"])
    if (r.reusable !== undefined && typeof r.reusable !== "boolean") throw new IpcValidationError("reusable must be a boolean")
    if (r.rotate !== undefined && typeof r.rotate !== "boolean") throw new IpcValidationError("rotate must be a boolean")
    const maxDays = r.reusable === true ? 365 : CONTACT_DAYS.max
    if (r.expiresInDays !== undefined && (typeof r.expiresInDays !== "number" || !Number.isInteger(r.expiresInDays) || r.expiresInDays < CONTACT_DAYS.min || r.expiresInDays > maxDays)) throw new IpcValidationError(`expiresInDays must be a whole number from ${CONTACT_DAYS.min} to ${maxDays}`)
    let note: string | undefined
    if (r.note !== undefined) {
      note = text(r.note, "note", CONTACT_NOTE_MAX, { empty: true }).trim()
      if (/[\u0000-\u001f\u007f]/u.test(note)) throw new IpcValidationError("note must be one line of text")
    }
    return { ...(note === undefined || note === "" ? {} : { note }), ...(r.expiresInDays === undefined ? {} : { expiresInDays: r.expiresInDays as number }), ...(r.reusable === undefined ? {} : { reusable: r.reusable }), ...(r.rotate === undefined ? {} : { rotate: r.rotate }) }
  },
  [CHANNELS.contactsCardCopy]: (raw) => ({ handle: pattern(record(raw, "contacts.card.copy", ["handle"]).handle, "handle", CONTACT_HANDLE) }),
  [CHANNELS.contactsCardDiscard]: (raw) => ({ handle: pattern(record(raw, "contacts.card.discard", ["handle"]).handle, "handle", CONTACT_HANDLE) }),
  [CHANNELS.contactsCards]: (raw) => { if (raw !== undefined) throw new IpcValidationError("contacts.cards takes no payload"); return undefined },
  [CHANNELS.contactsCardRevoke]: (raw) => ({ inviteId: pattern(record(raw, "contacts.card.revoke", ["inviteId"]).inviteId, "inviteId", CONTACT_INVITE_ID) }),
  [CHANNELS.contactsPreview]: (raw) => {
    const r = record(raw, "contacts.preview", ["source"])
    const s = record(r.source, "source", ["mode", "code"])
    if (s.mode === "clipboard") { if (s.code !== undefined) throw new IpcValidationError("source: a clipboard read takes no code"); return { source: { mode: "clipboard" as const } } }
    if (s.mode === "text") {
      const code = text(s.code, "code", 3_200).replace(/\s+/gu, "")
      if (!CONTACT_CODE.test(code)) throw new IpcValidationError("That is not a contact card: it looks damaged or cut short. Copy it again, whole.")
      return { source: { mode: "text" as const, code } }
    }
    throw new IpcValidationError("source.mode must be clipboard or text")
  },
  [CHANNELS.contactsRequest]: (raw) => {
    const r = record(raw, "contacts.request", ["address", "note"])
    const address = oneLine(r.address, "address", FRIEND_ADDRESS_MAX), note = r.note === undefined ? "" : oneLine(r.note, "note", FRIEND_NOTE_MAX)
    if (address === "") throw new IpcValidationError(BAD_FRIEND_ADDRESS)
    return { address, ...(note === "" ? {} : { note }) }
  },
  [CHANNELS.contactsConnect]: (raw) => {
    const r = record(raw, "contacts.connect", ["handle", "allowPrivate"])
    if (typeof r.allowPrivate !== "boolean") throw new IpcValidationError("allowPrivate must be true or false")
    return { handle: pattern(r.handle, "handle", CONTACT_HANDLE), allowPrivate: r.allowPrivate }
  },
  [CHANNELS.contactsOpenChat]: (raw) => ({ contactId: pattern(record(raw, "contacts.openChat", ["contactId"]).contactId, "contactId", CONTACT_ID) }),
  [CHANNELS.contactsGrantsGet]: (raw) => ({ contactId: pattern(record(raw, "contacts.grants.get", ["contactId"]).contactId, "contactId", CONTACT_ID) }),
  [CHANNELS.contactsGrantsSet]: (raw) => {
    const r = record(raw, "contacts.grants.set", ["contactId", "allowGroupInvites", "joinGroups", "agents"])
    if (typeof r.allowGroupInvites !== "boolean") throw new IpcValidationError("allowGroupInvites must be true or false")
    if (r.joinGroups !== undefined && typeof r.joinGroups !== "boolean") throw new IpcValidationError("joinGroups must be true or false")
    if (!Array.isArray(r.agents) || r.agents.length > CONTACT_MAX_GRANTED_AGENTS) throw new IpcValidationError(`agents must be an array of at most ${CONTACT_MAX_GRANTED_AGENTS} items`)
    const seen = new Set<string>()
    const agents = r.agents.map((item, idx) => {
      const entry = record(item, `agents[${idx}]`, ["agentId", "dailyRuns"])
      const agentId = opaque(entry.agentId, `agents[${idx}].agentId`)
      if (seen.has(agentId)) throw new IpcValidationError(`duplicate agentId ${agentId}`)
      seen.add(agentId)
      let dailyRuns: number | null = null
      if (entry.dailyRuns !== null && entry.dailyRuns !== undefined) {
        if (typeof entry.dailyRuns !== "number" || !Number.isInteger(entry.dailyRuns) || entry.dailyRuns < 0 || entry.dailyRuns > CONTACT_DAILY_RUNS_MAX) {
          throw new IpcValidationError(`dailyRuns must be a whole number from 0 to ${CONTACT_DAILY_RUNS_MAX}, or null`)
        }
        dailyRuns = entry.dailyRuns
      }
      return { agentId, dailyRuns }
    })
    return { contactId: pattern(r.contactId, "contactId", CONTACT_ID), allowGroupInvites: r.allowGroupInvites, ...(r.joinGroups === undefined ? {} : { joinGroups: r.joinGroups }), agents }
  },
  [CHANNELS.contactsPeerAgents]: (raw) => ({ contactId: pattern(record(raw, "contacts.peerAgents", ["contactId"]).contactId, "contactId", CONTACT_ID) }),
  [CHANNELS.contactsPeerAsk]: (raw) => {
    const r = record(raw, "contacts.peerAsk", ["contactId", "agentId", "message", "conversationId"])
    const contactId = pattern(r.contactId, "contactId", CONTACT_ID)
    const agentId = opaque(r.agentId, "agentId")
    const message = text(r.message, "message", LIMITS.input).trim()
    if (message === "") throw new IpcValidationError("message must not be empty")
    const conversationId = r.conversationId === undefined ? undefined : pattern(r.conversationId, "conversationId", CONVERSATION_ID)
    return { contactId, agentId, message, ...(conversationId === undefined ? {} : { conversationId }) }
  },
  [CHANNELS.contactsGroupInvite]: (raw) => {
    const r = record(raw, "contacts.groupInvite", ["contactId", "groupId", "note", "expiresInDays"])
    if (r.expiresInDays !== undefined && (typeof r.expiresInDays !== "number" || !Number.isInteger(r.expiresInDays) || r.expiresInDays < CONTACT_DAYS.min || r.expiresInDays > CONTACT_DAYS.max)) {
      throw new IpcValidationError(`expiresInDays must be a whole number from ${CONTACT_DAYS.min} to ${CONTACT_DAYS.max}`)
    }
    let note: string | undefined
    if (r.note !== undefined) {
      note = text(r.note, "note", CONTACT_NOTE_MAX, { empty: true }).trim()
      if (/[\u0000-\u001f\u007f]/u.test(note)) throw new IpcValidationError("note must be one line of text")
    }
    return {
      contactId: pattern(r.contactId, "contactId", CONTACT_ID),
      groupId: groupId(r.groupId),
      ...(note === undefined || note === "" ? {} : { note }),
      ...(r.expiresInDays === undefined ? {} : { expiresInDays: r.expiresInDays as number }),
    }
  },
  [CHANNELS.contactsGroupInvites]: (raw) => { if (raw !== undefined) throw new IpcValidationError("contacts.groupInvites takes no payload"); return undefined },
  [CHANNELS.contactsGroupInviteAccept]: (raw) => {
    const r = record(raw, "contacts.groupInvite.accept", ["inviteId", "agents", "asHumanOnly"])
    if (typeof r.asHumanOnly !== "boolean") throw new IpcValidationError("asHumanOnly must be true or false")
    const agents = agentRefs(r.agents, "agents", GROUP_LIMITS.agentsPerRequest, 0)
    if (agents.length === 0 && !r.asHumanOnly) throw new IpcValidationError("Choose at least one of your Agents, or choose “Just me”.")
    if (agents.length > 0 && r.asHumanOnly) throw new IpcValidationError("asHumanOnly is for joining without an Agent")
    return { inviteId: pattern(r.inviteId, "inviteId", CONTACT_GROUP_INVITE_ID), agents, asHumanOnly: r.asHumanOnly }
  },
  [CHANNELS.contactsGroupInviteDecline]: (raw) => ({ inviteId: pattern(record(raw, "contacts.groupInvite.decline", ["inviteId"]).inviteId, "inviteId", CONTACT_GROUP_INVITE_ID) }),
  [CHANNELS.friendsList]: nothing,
  [CHANNELS.friendsAddressCopy]: (raw) => ({ botId: opaque(record(raw, "friends.address.copy", ["botId"]).botId, "botId") }),
  [CHANNELS.friendsAsk]: (raw) => {
    const r = record(raw, "friends.ask", ["botId", "username", "note"])
    const note = r.note === undefined ? "" : oneLine(r.note, "note", FRIEND_NOTE_MAX)
    return { botId: opaque(r.botId, "botId"), username: friendName(r.username), ...(note === "" ? {} : { note }) }
  },
  [CHANNELS.friendsAccept]: (raw) => friendRequestOf(record(raw, "friends.accept", ["botId", "requestId"])),
  [CHANNELS.friendsRemove]: (raw) => friendRequestOf(record(raw, "friends.remove", ["botId", "requestId"])),
  [CHANNELS.friendsBlock]: (raw) => {
    const r = record(raw, "friends.block", ["botId", "username", "on"])
    if (typeof r.on !== "boolean") throw new IpcValidationError("on must be true or false")
    return { botId: opaque(r.botId, "botId"), username: friendName(r.username), on: r.on }
  },
  [CHANNELS.teamsList]: nothing,
  [CHANNELS.teamsCreate]: (raw) => {
    const r = record(raw, "teams.create", ["botId", "name", "description"])
    const name = oneLine(r.name, "name", TEAM_NAME_MAX), description = r.description === undefined ? "" : oneLine(r.description, "description", TEAM_DESCRIPTION_MAX)
    if (name === "") throw new IpcValidationError("请填写 team 的名称。")
    return { botId: opaque(r.botId, "botId"), name, ...(description === "" ? {} : { description }) }
  },
  [CHANNELS.teamsLeave]: (raw) => teamOf(record(raw, "teams.leave", ["botId", "teamId"])),
  [CHANNELS.teamsCode]: (raw) => teamOf(record(raw, "teams.code", ["botId", "teamId"])),
  [CHANNELS.teamsCodeCopy]: (raw) => {
    const r = record(raw, "teams.code.copy", ["botId", "teamId", "reset"])
    if (typeof r.reset !== "boolean") throw new IpcValidationError("reset must be true or false")
    return { ...teamOf(r), reset: r.reset }
  },
  [CHANNELS.teamsCodeRevoke]: (raw) => teamOf(record(raw, "teams.code.revoke", ["botId", "teamId"])),
  [CHANNELS.teamsRead]: nothing,
  [CHANNELS.teamsDiscard]: (raw) => ({ handle: pattern(record(raw, "teams.discard", ["handle"]).handle, "handle", TEAM_HANDLE) }),
  [CHANNELS.teamsJoin]: (raw) => ({ handle: pattern(record(raw, "teams.join", ["handle"]).handle, "handle", TEAM_HANDLE) }),
  [CHANNELS.teamsSignIn]: (raw) => {
    const r = record(raw, "teams.signIn", ["handle", "username", "register"])
    const username = text(r.username, "username", 64).trim()
    if (!ACCOUNT_USERNAME.test(username)) throw new IpcValidationError("用户名只能包含字母、数字、点、下划线和短横线。")
    if (typeof r.register !== "boolean") throw new IpcValidationError("register must be true or false")
    return { handle: pattern(r.handle, "handle", TEAM_HANDLE), username, register: r.register }
  },
  [CHANNELS.teamsDisconnect]: nothing,
  [CHANNELS.teamsMemberRemove]: (raw) => {
    const r = record(raw, "teams.member.remove", ["botId", "teamId", "accountId"])
    return { ...teamOf(r), accountId: opaque(r.accountId, "accountId") }
  },
  [CHANNELS.teamsRole]: (raw) => {
    const r = record(raw, "teams.role", ["botId", "teamId", "accountId", "role"])
    if (r.role !== "admin" && r.role !== "member") throw new IpcValidationError("role must be admin or member")
    return { ...teamOf(r), accountId: opaque(r.accountId, "accountId"), role: r.role }
  },
  [CHANNELS.teamsBotOpen]: (raw) => {
    const r = record(raw, "teams.bot.open", ["botId", "teamId", "agentId", "dailyRuns"])
    if (r.dailyRuns !== undefined && (typeof r.dailyRuns !== "number" || !Number.isInteger(r.dailyRuns) || r.dailyRuns < 1 || r.dailyRuns > TEAM_DAILY_RUNS_MAX)) throw new IpcValidationError(`每天的次数要在 1 到 ${TEAM_DAILY_RUNS_MAX} 之间。`)
    return { ...teamOf(r), agentId: opaque(r.agentId, "agentId"), ...(r.dailyRuns === undefined ? {} : { dailyRuns: r.dailyRuns as number }) }
  },
  [CHANNELS.teamsBotClose]: (raw) => {
    const r = record(raw, "teams.bot.close", ["botId", "teamId", "agent"])
    return { ...teamOf(r), agent: teamAgent(r.agent) }
  },
  [CHANNELS.teamsBotAsk]: (raw) => {
    const r = record(raw, "teams.bot.ask", ["botId", "teamId", "agent", "message", "conversationId"])
    const message = text(r.message, "message", LIMITS.input).trim()
    if (message === "") throw new IpcValidationError("message must not be empty")
    return { ...teamOf(r), agent: teamAgent(r.agent), message, ...(r.conversationId === undefined ? {} : { conversationId: pattern(r.conversationId, "conversationId", CONVERSATION_ID) }) }
  },
  [CHANNELS.groupsInvite]: (raw) => {
    const r = record(raw, "groups.invite", ["botId", "groupId", "note", "expiresInDays", "reusable", "rotate"])
    if (r.reusable !== undefined && typeof r.reusable !== "boolean") throw new IpcValidationError("reusable must be a boolean")
    if (r.rotate !== undefined && typeof r.rotate !== "boolean") throw new IpcValidationError("rotate must be a boolean")
    const maxDays = r.reusable === true ? 365 : INVITE_DAYS.max
    if (r.expiresInDays !== undefined && (typeof r.expiresInDays !== "number" || !Number.isInteger(r.expiresInDays) || r.expiresInDays < INVITE_DAYS.min || r.expiresInDays > maxDays)) throw new IpcValidationError(`expiresInDays must be a whole number from ${INVITE_DAYS.min} to ${maxDays}`)
    let note: string | undefined
    if (r.note !== undefined) { note = text(r.note, "note", 200, { empty: true }).trim(); // eslint-disable-next-line no-control-regex
      if (/[\u0000-\u001f\u007f]/u.test(note)) throw new IpcValidationError("note must be one line of text") }
    return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), ...(note === undefined || note === "" ? {} : { note }), ...(r.expiresInDays === undefined ? {} : { expiresInDays: r.expiresInDays as number }), ...(r.reusable === undefined ? {} : { reusable: r.reusable }), ...(r.rotate === undefined ? {} : { rotate: r.rotate }) }
  },
  [CHANNELS.groupsInviteCopy]: (raw) => ({ handle: pattern(record(raw, "groups.invite.copy", ["handle"]).handle, "handle", INVITE_HANDLE) }),
  [CHANNELS.groupsInviteDiscard]: (raw) => ({ handle: pattern(record(raw, "groups.invite.discard", ["handle"]).handle, "handle", INVITE_HANDLE) }),
  [CHANNELS.groupsInvitations]: (raw) => { const r = record(raw, "groups.invitations", ["botId", "groupId"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId) } },
  [CHANNELS.groupsInvitationRevoke]: (raw) => { const r = record(raw, "groups.invitations.revoke", ["botId", "groupId", "invitationId"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), invitationId: pattern(r.invitationId, "invitationId", INVITATION_ID) } },
  [CHANNELS.groupsJoinPreview]: (raw) => {
    const r = record(raw, "groups.join.preview", ["source", "botId", "allowPrivate"])
    const s = record(r.source, "source", ["mode", "code"])
    let source: Payloads[typeof CHANNELS.groupsJoinPreview]["source"]
    if (s.mode === "clipboard") { if (s.code !== undefined) throw new IpcValidationError("source: a clipboard read takes no code"); source = { mode: "clipboard" } }
    else if (s.mode === "text") { const code = text(s.code, "code", 8_200).replace(/\s+/gu, ""); if (!INVITATION_CODE.test(code)) throw new IpcValidationError("That is not an invitation code: it looks damaged or cut short. Copy it again, whole."); source = { mode: "text", code } }
    else throw new IpcValidationError("source.mode must be clipboard or text")
    if (r.allowPrivate !== undefined && typeof r.allowPrivate !== "boolean") throw new IpcValidationError("allowPrivate must be true or false")
    return { source, ...(r.botId === undefined ? {} : { botId: opaque(r.botId, "botId") }), ...(r.allowPrivate === undefined ? {} : { allowPrivate: r.allowPrivate }) }
  },
  [CHANNELS.groupsJoinAccept]: (raw) => {
    const r = record(raw, "groups.join.accept", ["handle", "botId", "agents", "asHumanOnly"])
    if (typeof r.asHumanOnly !== "boolean") throw new IpcValidationError("asHumanOnly must be true or false")
    const agents = agentRefs(r.agents, "agents", GROUP_LIMITS.agentsPerRequest, 0)
    if (agents.length === 0 && !r.asHumanOnly) throw new IpcValidationError("Choose at least one of your Agents, or choose “Just me”.")
    if (agents.length > 0 && r.asHumanOnly) throw new IpcValidationError("asHumanOnly is for joining without an Agent")
    return { handle: pattern(r.handle, "handle", INVITE_HANDLE), botId: opaque(r.botId, "botId"), agents, asHumanOnly: r.asHumanOnly }
  },
  [CHANNELS.groupsJoinDecline]: (raw) => ({ handle: pattern(record(raw, "groups.join.decline", ["handle"]).handle, "handle", INVITE_HANDLE) }),
  [CHANNELS.groupsPeople]: (raw) => { const r = record(raw, "groups.people", ["botId", "groupId"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId) } },
  [CHANNELS.groupsPeopleRole]: (raw) => {
    const r = record(raw, "groups.people.role", ["botId", "groupId", "person", "role"])
    if (r.role !== "admin" && r.role !== "member") throw new IpcValidationError("role must be admin or member")
    return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), person: pattern(r.person, "person", PERSON_HANDLE), role: r.role }
  },
  [CHANNELS.groupsPeopleRemove]: (raw) => { const r = record(raw, "groups.people.remove", ["botId", "groupId", "person"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), person: pattern(r.person, "person", PERSON_HANDLE) } },
  [CHANNELS.groupsLeave]: (raw) => { const r = record(raw, "groups.leave", ["botId", "groupId"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId) } },
  [CHANNELS.groupsMyAgentsAdd]: (raw) => { const r = record(raw, "groups.myAgents.add", ["botId", "groupId", "agents"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), agents: agentRefs(r.agents, "agents", GROUP_LIMITS.agentsPerRequest) } },
  [CHANNELS.groupsMyAgentsRemove]: (raw) => { const r = record(raw, "groups.myAgents.remove", ["botId", "groupId", "agent"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), agent: agentRefOf(r.agent, "agent") } },
  [CHANNELS.groupsControlsGet]: (raw) => { const r = record(raw, "groups.controls.get", ["botId", "groupId", "agent"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), agent: agentRefOf(r.agent, "agent") } },
  [CHANNELS.groupsControlsSet]: (raw) => {
    const r = record(raw, "groups.controls.set", ["botId", "groupId", "agent", "controls"])
    const c = record(r.controls, "controls", ["reply", "muted", "dailyRuns", "dailyRunsFromOthers", "files"])
    if (c.reply !== "automatic" && c.reply !== "ask_me") throw new IpcValidationError("reply must be automatic or ask_me")
    if (typeof c.muted !== "boolean") throw new IpcValidationError("muted must be true or false")
    if (c.files !== "all" && c.files !== "images_only" && c.files !== "none") throw new IpcValidationError("files must be all, images_only or none")
    const budget = (value: unknown, field: string): number | null => {
      if (value === null) return null
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > CONTROL_LIMITS.maxRuns) throw new IpcValidationError(`${field} must be a whole number from 0 to ${CONTROL_LIMITS.maxRuns}, or no limit`)
      return value
    }
    return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), agent: agentRefOf(r.agent, "agent"), controls: { reply: c.reply, muted: c.muted, dailyRuns: budget(c.dailyRuns, "dailyRuns"), dailyRunsFromOthers: budget(c.dailyRunsFromOthers, "dailyRunsFromOthers"), files: c.files } }
  },
  [CHANNELS.groupsDraftsHeld]: (raw) => { if (raw !== undefined) throw new IpcValidationError("groups.drafts.held takes no payload"); return undefined },
  [CHANNELS.groupsDraftsList]: (raw) => { const r = record(raw, "groups.drafts.list", ["botId", "groupId", "agent"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), agent: agentRefOf(r.agent, "agent") } },
  [CHANNELS.groupsDraftsDecide]: (raw) => {
    const r = record(raw, "groups.drafts.decide", ["botId", "groupId", "agent", "grantSeq", "decision"])
    if (r.decision !== "approve" && r.decision !== "reject") throw new IpcValidationError("decision must be approve or reject")
    return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), agent: agentRefOf(r.agent, "agent"), grantSeq: seqNumber(r.grantSeq, "grantSeq"), decision: r.decision }
  },
  [CHANNELS.groupsPinsDecide]: (raw) => {
    const r = record(raw, "groups.pins.decide", ["botId", "groupId", "pinId", "decision"])
    if (r.decision !== "confirm" && r.decision !== "reject") throw new IpcValidationError("decision must be confirm or reject")
    return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), pinId: pattern(r.pinId, "pinId", MEMORY_ID), decision: r.decision }
  },
  [CHANNELS.groupsPinsRemove]: (raw) => { const r = record(raw, "groups.pins.remove", ["botId", "groupId", "pinId"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), pinId: pattern(r.pinId, "pinId", MEMORY_ID) } },
  [CHANNELS.groupsMemoryGet]: (raw) => { const r = record(raw, "groups.memory.get", ["botId", "groupId"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId) } },
  [CHANNELS.groupsMemorySet]: (raw) => {
    const r = record(raw, "groups.memory.set", ["botId", "groupId", "policy", "agent", "promote", "onLeave"])
    const base = { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId) }
    if (r.policy !== undefined) {
      if (r.agent !== undefined || r.promote !== undefined || r.onLeave !== undefined) throw new IpcValidationError("groups.memory.set takes the group's policy or an Agent's settings, not both")
      if (!(GROUP_MEMORY_POLICIES as readonly unknown[]).includes(r.policy)) throw new IpcValidationError("policy must be may_be_learnt or stays_here")
      return { ...base, policy: r.policy as GroupMemoryPolicy }
    }
    if (r.agent === undefined) throw new IpcValidationError("groups.memory.set: nothing to change")
    if (r.promote === undefined && r.onLeave === undefined) throw new IpcValidationError("groups.memory.set: nothing to change")
    if (r.promote !== undefined && !(PROMOTE_SETTINGS as readonly unknown[]).includes(r.promote)) throw new IpcValidationError("promote must be ask, auto or never")
    if (r.onLeave !== undefined && !(ON_LEAVE_SETTINGS as readonly unknown[]).includes(r.onLeave)) throw new IpcValidationError("onLeave must be archive_30d or purge")
    return { ...base, agent: agentRefOf(r.agent, "agent"), ...(r.promote === undefined ? {} : { promote: r.promote as PromoteSetting }), ...(r.onLeave === undefined ? {} : { onLeave: r.onLeave as OnLeaveSetting }) }
  },
  [CHANNELS.groupsMemoryForget]: (raw) => {
    const r = record(raw, "groups.memory.forget", ["botId", "groupId", "agent", "alsoPromoted"])
    if (typeof r.alsoPromoted !== "boolean") throw new IpcValidationError("alsoPromoted must be true or false")
    return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), agent: agentRefOf(r.agent, "agent"), alsoPromoted: r.alsoPromoted }
  },
  [CHANNELS.dreamReportGet]: (raw) => { const r = record(raw, "dream.report.get", ["botId", "agent"]); return { botId: opaque(r.botId, "botId"), agent: agentRefOf(r.agent, "agent") } },
  [CHANNELS.dreamReportDecide]: (raw) => {
    const r = record(raw, "dream.report.decide", ["botId", "agent", "reportId", "decisions", "groupPolicy", "groupId"])
    if (!Array.isArray(r.decisions) || r.decisions.length > DREAM_DECISIONS_MAX) throw new IpcValidationError(`decisions must be a list of at most ${DREAM_DECISIONS_MAX}`)
    const decisions = r.decisions.map((item): { candidateId: string; decision: "approve" | "reject" } => {
      const d = record(item, "decision", ["candidateId", "decision"])
      if (d.decision !== "approve" && d.decision !== "reject") throw new IpcValidationError("decision must be approve or reject")
      return { candidateId: pattern(d.candidateId, "candidateId", MEMORY_ID), decision: d.decision }
    })
    if (new Set(decisions.map((d) => d.candidateId)).size !== decisions.length) throw new IpcValidationError("a candidate is decided once")
    if (r.groupPolicy !== undefined && r.groupPolicy !== "never") throw new IpcValidationError("groupPolicy can only be never")
    if (decisions.length === 0 && r.groupPolicy === undefined) throw new IpcValidationError("dream.report.decide: nothing to decide")
    if ((r.groupPolicy === undefined) !== (r.groupId === undefined)) throw new IpcValidationError("groupPolicy goes with the groupId it is about")
    return {
      botId: opaque(r.botId, "botId"), agent: agentRefOf(r.agent, "agent"), reportId: pattern(r.reportId, "reportId", MEMORY_ID), decisions,
      ...(r.groupPolicy === undefined ? {} : { groupPolicy: "never" as const, groupId: groupId(r.groupId) }),
    }
  },
  [CHANNELS.memoryShareableSet]: (raw) => {
    const r = record(raw, "memory.shareable.set", ["botId", "agent", "entryId", "shareable"])
    const shareable = r.shareable === null ? null : r.shareable === "groups" ? "groups" : pattern(r.shareable, "shareable", /^group:[A-Za-z0-9_-]{26}$/u)
    return { botId: opaque(r.botId, "botId"), agent: agentRefOf(r.agent, "agent"), entryId: pattern(r.entryId, "entryId", MEMORY_ID), shareable }
  },
  [CHANNELS.personalMemoryList]: (raw) => {
    const r = record(raw, "personalMemory.list", ["botId", "agent"])
    return { botId: opaque(r.botId, "botId"), agent: agentRefOf(r.agent, "agent") }
  },
  [CHANNELS.personalMemoryRemember]: (raw) => {
    const r = record(raw, "personalMemory.remember", ["botId", "agent", "text", "scope"])
    if (!(PERSONAL_MEMORY_SCOPES as readonly unknown[]).includes(r.scope)) throw new IpcValidationError("scope must be agent or person")
    return { botId: opaque(r.botId, "botId"), agent: agentRefOf(r.agent, "agent"), text: text(r.text, "text", PERSONAL_MEMORY_LIMITS.text), scope: r.scope as PersonalMemoryScopeChoice }
  },
  [CHANNELS.personalMemoryEdit]: (raw) => {
    const r = record(raw, "personalMemory.edit", ["botId", "agent", "candidateId", "content", "expectedRevision"])
    const rev = revision(r.expectedRevision)
    if (rev < 1) throw new IpcValidationError("expectedRevision must be a positive integer")
    return { botId: opaque(r.botId, "botId"), agent: agentRefOf(r.agent, "agent"), candidateId: pattern(r.candidateId, "candidateId", MEMORY_ID), content: text(r.content, "content", PERSONAL_MEMORY_LIMITS.text), expectedRevision: rev }
  },
  [CHANNELS.personalMemoryConfirm]: (raw) => {
    const r = record(raw, "personalMemory.confirm", ["botId", "agent", "candidateId", "expectedRevision", "use"])
    const rev = revision(r.expectedRevision)
    if (rev < 1) throw new IpcValidationError("expectedRevision must be a positive integer")
    if (r.use !== undefined && !(PERSONAL_MEMORY_USES as readonly unknown[]).includes(r.use)) throw new IpcValidationError("use must be profile or retrieval")
    return { botId: opaque(r.botId, "botId"), agent: agentRefOf(r.agent, "agent"), candidateId: pattern(r.candidateId, "candidateId", MEMORY_ID), expectedRevision: rev, ...(r.use === undefined ? {} : { use: r.use as PersonalMemoryUse }) }
  },
  [CHANNELS.personalMemoryForget]: (raw) => {
    const r = record(raw, "personalMemory.forget", ["botId", "agent", "candidateId", "expectedRevision"])
    const rev = revision(r.expectedRevision)
    if (rev < 1) throw new IpcValidationError("expectedRevision must be a positive integer")
    return { botId: opaque(r.botId, "botId"), agent: agentRefOf(r.agent, "agent"), candidateId: pattern(r.candidateId, "candidateId", MEMORY_ID), expectedRevision: rev }
  },
  [CHANNELS.personalMemoryDream]: (raw) => {
    const r = record(raw, "personalMemory.dream", ["botId", "agent"])
    return { botId: opaque(r.botId, "botId"), agent: agentRefOf(r.agent, "agent") }
  },
  [CHANNELS.attachChoose]: (raw) => ({ scope: scopeOf(record(raw, "attach.choose", ["scope"]).scope) }),
  [CHANNELS.attachPaste]: (raw) => ({ scope: scopeOf(record(raw, "attach.paste", ["scope"]).scope) }),
  [CHANNELS.attachDrop]: (raw) => { const r = record(raw, "attach.drop", ["scope", "paths"]); return { scope: scopeOf(r.scope), paths: droppedPaths(r.paths) } },
  [CHANNELS.attachRemove]: (raw) => ({ handle: attachHandle(record(raw, "attach.remove", ["handle"]).handle) }),
  [CHANNELS.attachList]: (raw) => ({ scope: scopeOf(record(raw, "attach.list", ["scope"]).scope) }),
  [CHANNELS.attachPrivate]: (raw) => {
    const r = record(raw, "attach.private", ["handle", "private"])
    if (typeof r.private !== "boolean") throw new IpcValidationError("private must be true or false")
    return { handle: attachHandle(r.handle), private: r.private }
  },
  [CHANNELS.attachClear]: (raw) => ({ scope: scopeOf(record(raw, "attach.clear", ["scope"]).scope) }),
  [CHANNELS.attachSave]: (raw) => ({ handle: attachHandle(record(raw, "attach.save", ["handle"]).handle) }),
  [CHANNELS.attachSaveAll]: (raw) => {
    const handles = handleList(record(raw, "attach.saveAll", ["handles"]).handles, "handles", ATTACH_LIMITS.saveAll)
    if (handles.length === 0) throw new IpcValidationError("handles names no file")
    return { handles }
  },
  [CHANNELS.attachOpen]: (raw) => ({ handle: attachHandle(record(raw, "attach.open", ["handle"]).handle) }),
  [CHANNELS.attachRemoveFile]: (raw) => ({ handle: attachHandle(record(raw, "attach.removeFile", ["handle"]).handle) }),
  [CHANNELS.groupsQcaTargets]: (raw) => { if (raw !== undefined) throw new IpcValidationError("groups.qcaTargets takes no payload"); return undefined },
  [CHANNELS.groupsWaitingGet]: (raw) => { const r = record(raw, "groups.waiting.get", ["botId", "groupId", "agent", "grantSeq"]); return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), agent: agentRefOf(r.agent, "agent"), grantSeq: grantSeq(r.grantSeq) } },
  [CHANNELS.groupsWaitingDecide]: (raw) => {
    const r = record(raw, "groups.waiting.decide", ["botId", "groupId", "agent", "grantSeq", "approvalId", "expectedRevision", "decision"])
    // A group has no standing approvals: "approve_always" is not a decision here.
    if (r.decision !== "approve" && r.decision !== "reject") throw new IpcValidationError("decision must be approve or reject")
    return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), agent: agentRefOf(r.agent, "agent"), grantSeq: grantSeq(r.grantSeq), approvalId: opaque(r.approvalId, "approvalId"), expectedRevision: revision(r.expectedRevision), decision: r.decision }
  },
  [CHANNELS.groupsWaitingReply]: (raw) => {
    const r = record(raw, "groups.waiting.reply", ["botId", "groupId", "agent", "grantSeq", "expectedRevision", "message"])
    return { botId: opaque(r.botId, "botId"), groupId: groupId(r.groupId), agent: agentRefOf(r.agent, "agent"), grantSeq: grantSeq(r.grantSeq), expectedRevision: revision(r.expectedRevision), message: text(r.message, "message", LIMITS.reply) }
  },
  [CHANNELS.quickOpen]: (raw) => {
    const r = record(raw, "quick.open", ["botId", "agent", "conversationId"])
    const agent = record(r.agent, "agent", ["ownerAccountId", "agentId"])
    return { botId: opaque(r.botId, "botId"), agent: { ownerAccountId: opaque(agent.ownerAccountId, "ownerAccountId"), agentId: opaque(agent.agentId, "agentId") }, conversationId: pattern(r.conversationId, "conversationId", CONVERSATION_ID) }
  },
  // ------------------------------------------------------------ qcaShell (Task 2)
  [CHANNELS.qcaShellWorkspaceConnections]: (raw) =>
    qcaIdentityConnectionTarget(record(raw, "qcaShell.workspaceConnections", ["region", "identityId"])),
  [CHANNELS.qcaShellAddConnection]: (raw) => {
    const { r: { vault, name }, target } = qcaConnectionPayload(raw, "qcaShell.addConnection", ["vault", "name"])
    if (!validQcaSecretName(name)) throw new IpcValidationError("Enter a valid environment variable name.")
    return { ...target, vault: pattern(vault, "vault", /^[a-f0-9]{32}$/u), name }
  },
  [CHANNELS.qcaShellConnectionHelp]: (raw) => {
    const { r: { destination }, target } = qcaConnectionPayload(raw, "qcaShell.connectionHelp", ["destination"])
    if (destination !== "qoder" && destination !== "cursor" && destination !== "github") throw new IpcValidationError("Choose a supported provider.")
    return { ...target, destination }
  },
  [CHANNELS.qcaShellCatalog]: (raw) => raw === undefined || raw === null ? undefined : qcaRegion(record(raw, "qcaShell.catalog", ["region"]).region),
  [CHANNELS.qcaShellAgentSettings]: (raw) => {
    const { qcaBotId } = record(raw, "qcaShell.agentSettings", ["qcaBotId"])
    return { qcaBotId: pattern(qcaBotId, "qcaBotId", /^qca-[0-9a-f]{32}$/u) }
  },
  [CHANNELS.qcaShellUpdateAgentSettings]: (raw) => {
    const { qcaBotId, change } = record(raw, "qcaShell.updateAgentSettings", ["qcaBotId", "change"])
    return { qcaBotId: pattern(qcaBotId, "qcaBotId", /^qca-[0-9a-f]{32}$/u), change: qcaSettingsMutation(change) }
  },
  [CHANNELS.qcaShellOpenCollaboration]: (raw) => {
    const { qcaBotId, phase } = record(raw, "qcaShell.openCollaboration", ["qcaBotId", "phase"])
    if (phase !== "prepare" && phase !== "open") throw new IpcValidationError("Choose a collaboration navigation step.")
    return { qcaBotId: pattern(qcaBotId, "qcaBotId", /^qca-[0-9a-f]{32}$/u), phase }
  },
  [CHANNELS.qcaShellCreateEnvironment]: (raw) => {
    const r = record(raw, "qcaShell.createEnvironment", ["region", "name", "git", "cursorOrigin", "submission"])
    const region = qcaRegion(r.region).region
    if (region === undefined) throw new IpcValidationError("Choose the global or China Qoder region.")
    if (typeof r.git !== "boolean" || typeof r.cursorOrigin !== "boolean") {
      throw new IpcValidationError("Choose which command-line tools to preinstall.")
    }
    const name = text(r.name, "name", 80).trim()
    if (!name) throw new IpcValidationError("Enter an environment name.")
    return { region, name, git: r.git, cursorOrigin: r.cursorOrigin, submission: pattern(r.submission, "submission", SUBMISSION_ID) }
  },
  [CHANNELS.qcaShellCreateBot]: (raw) => {
    const r = record(raw, "qcaShell.createBot", ["region", "name", "purpose", "identityId", "environmentId", "submission", "startingModel"])
    const region = qcaRegion(r.region).region
    if (region === undefined) throw new IpcValidationError("Choose the global or China Qoder region.")
    const qcaId = (value: unknown, field: string, prefix: string): string => {
      const id = opaque(value, field)
      if (!id.startsWith(prefix) || !/^[A-Za-z0-9_-]+$/u.test(id)) throw new IpcValidationError(`Invalid Qoder ${field}.`)
      return id
    }
    const purpose = text(r.purpose, "purpose", 512).trim()
    if (purpose === "") throw new IpcValidationError("purpose must not be empty")
    const startingModel = qcaModelChoice(r.startingModel, "startingModel")
    return {
      region, name: botName(r.name), purpose, identityId: qcaId(r.identityId, "identityId", "idn_"),
      environmentId: qcaId(r.environmentId, "environmentId", "env_"), submission: pattern(r.submission, "submission", SUBMISSION_ID),
      ...(startingModel === undefined ? {} : { startingModel }),
    }
  },
  [CHANNELS.qcaShellSessions]: (raw) => ({ qcaBotId: opaque(record(raw, "qcaShell.sessions", ["qcaBotId"]).qcaBotId, "qcaBotId") }),
  [CHANNELS.qcaShellSession]: (raw) => ({ sessionId: pattern(record(raw, "qcaShell.session", ["sessionId"]).sessionId, "sessionId", QCA_SESSION_ID) }),
  [CHANNELS.qcaShellHistory]: (raw) => {
    const r = record(raw, "qcaShell.history", ["sessionId", "after"])
    return { sessionId: pattern(r.sessionId, "sessionId", QCA_SESSION_ID), ...(r.after === undefined ? {} : { after: pattern(r.after, "after", QCA_EVENT_ID) }) }
  },
  [CHANNELS.qcaShellSessionModels]: (raw) => {
    const r = record(raw, "qcaShell.sessionModels", ["region", "qcaBotId"])
    if (Object.hasOwn(r, "qcaBotId") && !Object.hasOwn(r, "region")) return { qcaBotId: opaque(r.qcaBotId, "qcaBotId") }
    if (Object.hasOwn(r, "region") && !Object.hasOwn(r, "qcaBotId")) {
      const region = qcaRegion(r.region).region
      if (region !== undefined) return { region }
    }
    throw new IpcValidationError("Choose a Qoder region or Bot to list models.")
  },
  [CHANNELS.qcaShellCreateSession]: (raw) => {
    const r = record(raw, "qcaShell.createSession", ["qcaBotId", "title", "submission", "modelOverride"])
    const title = r.title === undefined ? undefined : text(r.title, "title", 200).trim()
    const modelOverride = qcaModelChoice(r.modelOverride, "modelOverride")
    return { qcaBotId: opaque(r.qcaBotId, "qcaBotId"), ...(modelOverride === undefined ? {} : { modelOverride }), ...(title === undefined || title === "" ? {} : { title }), submission: pattern(r.submission, "submission", SUBMISSION_ID) }
  },
  [CHANNELS.qcaShellSend]: (raw) => {
    const r = record(raw, "qcaShell.send", ["sessionId", "text", "submission"])
    return { sessionId: pattern(r.sessionId, "sessionId", QCA_SESSION_ID), text: text(r.text, "text", LIMITS.input), submission: pattern(r.submission, "submission", SUBMISSION_ID) }
  },
  [CHANNELS.qcaShellConfirm]: (raw) => {
    const r = record(raw, "qcaShell.confirm", ["sessionId", "toolUseId", "decision", "submission"])
    if (r.decision !== "allow" && r.decision !== "deny") throw new IpcValidationError("decision must be allow or deny")
    return { sessionId: pattern(r.sessionId, "sessionId", QCA_SESSION_ID), toolUseId: pattern(r.toolUseId, "toolUseId", QCA_EVENT_ID), decision: r.decision, submission: pattern(r.submission, "submission", SUBMISSION_ID) }
  },
  [CHANNELS.qcaShellCancel]: (raw) => {
    const r = record(raw, "qcaShell.cancel", ["sessionId", "submission"])
    return { sessionId: pattern(r.sessionId, "sessionId", QCA_SESSION_ID), submission: pattern(r.submission, "submission", SUBMISSION_ID) }
  },
  [CHANNELS.qcaShellAttach]: (raw) => {
    const r = record(raw, "qcaShell.attach", ["sessionId", "after"])
    return { sessionId: pattern(r.sessionId, "sessionId", QCA_SESSION_ID), ...(r.after === undefined ? {} : { after: pattern(r.after, "after", QCA_EVENT_ID) }) }
  },
  [CHANNELS.qcaShellDetach]: (raw) => ({ sessionId: pattern(record(raw, "qcaShell.detach", ["sessionId"]).sessionId, "sessionId", QCA_SESSION_ID) }),
  [CHANNELS.qcaShellCredentialState]: (raw) => qcaRequiredRegion(raw, "qcaShell.credentialState"),
  [CHANNELS.qcaShellConnect]: (raw) => qcaRequiredRegion(raw, "qcaShell.connect"),
  [CHANNELS.qcaShellDisconnect]: (raw) => qcaRequiredRegion(raw, "qcaShell.disconnect"),
  [CHANNELS.qcaShellNotificationState]: nothing,
  [CHANNELS.qcaShellRegisterNotifications]: nothing,
  [CHANNELS.qcaShellUnregisterNotifications]: nothing,

  // ---- desktop A2A shell (Task 3). Whitelisted keys only: a credential-shaped field is refused, never trimmed.
  [CHANNELS.a2aShellBots]: nothing,
  [CHANNELS.a2aPickFiles]: (raw) => ({ botId: opaque(record(raw, "a2a.pickFiles", ["botId"]).botId, "botId") }),
  [CHANNELS.a2aShowFile]: (raw) => {
    const r = record(raw, "a2a.showFile", ["botId", "runId", "revisionId", "name", "action"])
    const name = a2aFileName(r.name)
    if (r.action !== "preview" && r.action !== "save") throw new IpcValidationError("Expected preview or save")
    return { botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId"), revisionId: opaque(r.revisionId, "revisionId"), name, action: r.action }
  },
  [CHANNELS.a2aSaveFiles]: (raw) => {
    const r = record(raw, "a2a.saveFiles", ["botId", "runId", "files"])
    if (!Array.isArray(r.files) || r.files.length < 1 || r.files.length > ATTACH_LIMITS.saveAll) throw new IpcValidationError(`files must be a list of 1 to ${ATTACH_LIMITS.saveAll} files`)
    const files = r.files.map((item) => { const file = record(item, "files", ["revisionId", "name"]); return { revisionId: opaque(file.revisionId, "revisionId"), name: a2aFileName(file.name) } })
    return { botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId"), files }
  },
  [CHANNELS.a2aShellPmChat]: parsePmChatInput,
  [CHANNELS.a2aShellPaste]: nothing,
  [CHANNELS.a2aShellRemove]: (raw) => ({ botId: opaque(record(raw, "a2aShell.remove", ["botId"]).botId, "botId") }),
  [CHANNELS.a2aShellCard]: (raw) => ({ botId: opaque(record(raw, "a2aShell.card", ["botId"]).botId, "botId") }),
  [CHANNELS.a2aShellRun]: (raw) => {
    const op = (raw as Rec | null)?.op
    if (op === "start") {
      const r = record(raw, "a2aShell.run", ["op", "botId", "agent", "input", "conversation", "context", "handles"])
      const handles = handleList(r.handles === undefined ? [] : r.handles, "handles", ATTACH_LIMITS.runImages)
      const agent = record(r.agent, "agent", ["ownerAccountId", "agentId"])
      const context = r.context === undefined ? undefined : a2aRunContext(r.context)
      return {
        op, botId: opaque(r.botId, "botId"),
        agent: { ownerAccountId: opaque(agent.ownerAccountId, "ownerAccountId"), agentId: opaque(agent.agentId, "agentId") },
        input: text(r.input, "input", LIMITS.input, { empty: handles.length > 0 }),
        ...(handles.length ? { handles } : {}),
        ...(r.conversation === undefined ? {} : { conversation: pattern(r.conversation, "conversation", CONVERSATION_ID) }),
        ...(context === undefined ? {} : { context }),
      }
    }
    if (op === "get") {
      const r = record(raw, "a2aShell.run", ["op", "botId", "runId"])
      return { op, botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId") }
    }
    if (op === "reply") {
      const r = record(raw, "a2aShell.run", ["op", "botId", "runId", "expectedRevision", "message"])
      return { op, botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId"), expectedRevision: revision(r.expectedRevision), message: text(r.message, "message", LIMITS.reply) }
    }
    if (op === "history") {
      const r = record(raw, "a2aShell.run", ["op", "botId", "conversationId", "limit"])
      if (r.limit !== undefined && (typeof r.limit !== "number" || !Number.isSafeInteger(r.limit) || r.limit < 1 || r.limit > 100)) throw new IpcValidationError("limit must be a whole number from 1 to 100")
      return { op, botId: opaque(r.botId, "botId"), conversationId: pattern(r.conversationId, "conversationId", CONVERSATION_ID), ...(r.limit === undefined ? {} : { limit: r.limit }) }
    }
    if (op === "recent") {
      const r = record(raw, "a2aShell.run", ["op", "botId", "limit"])
      if (r.limit !== undefined && (typeof r.limit !== "number" || !Number.isSafeInteger(r.limit) || r.limit < 1 || r.limit > 100)) throw new IpcValidationError("limit must be a whole number from 1 to 100")
      return { op, botId: opaque(r.botId, "botId"), ...(r.limit === undefined ? {} : { limit: r.limit }) }
    }
    throw new IpcValidationError("op must be start, get, reply, history or recent")
  },
  [CHANNELS.a2aShellEvents]: (raw) => {
    const r = record(raw, "a2aShell.events", ["botId", "runId", "after", "detach"])
    if (r.detach !== undefined && r.detach !== true) throw new IpcValidationError("detach must be true when present")
    if (r.after !== undefined && (typeof r.after !== "number" || !Number.isSafeInteger(r.after) || r.after < 0)) throw new IpcValidationError("after must be a non-negative integer")
    if (r.detach === true && r.after !== undefined) throw new IpcValidationError("detach takes no cursor")
    return { botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId"), ...(r.after === undefined ? {} : { after: r.after }), ...(r.detach === true ? { detach: true as const } : {}) }
  },
  [CHANNELS.a2aShellCancel]: (raw) => { const r = record(raw, "a2aShell.cancel", ["botId", "runId"]); return { botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId") } },
  [CHANNELS.a2aShellHistoryRead]: nothing,
  [CHANNELS.a2aShellHistoryWrite]: (raw) => {
    const r = record(raw, "a2aShell.historyWrite", ["botId", "snapshot"])
    const botId = opaque(r.botId, "botId")
    const snap = record(r.snapshot, "snapshot", ["version", "botId", "conversations"])
    if (snap.version !== 1) throw new IpcValidationError("snapshot.version must be 1")
    if (snap.botId !== undefined && snap.botId !== botId) throw new IpcValidationError("snapshot.botId must match botId")
    if (!Array.isArray(snap.conversations)) throw new IpcValidationError("snapshot.conversations must be a list")
    assertNoForbiddenHistoryKeys(snap)
    let encoded: string
    try { encoded = JSON.stringify(snap) } catch { throw new IpcValidationError("snapshot must be JSON-serializable") }
    if (new TextEncoder().encode(encoded).length > 1_048_576) throw new IpcValidationError("A2A history snapshot exceeds size limit")
    const sanitized = sanitizeA2aBotHistory(snap, botId)
    if (sanitized === null) throw new IpcValidationError("Invalid A2A history snapshot")
    return { botId, snapshot: sanitized }
  },
}

/** Context items of an A2A shell run: the engine's own bounded shape (text only, never a path or bytes). */
function a2aRunContext(raw: unknown): RunContextItem[] {
  if (!Array.isArray(raw) || raw.length > 8) throw new IpcValidationError("context must be a list of at most 8 items")
  return raw.map((item) => {
    const r = record(item, "context item", ["kind", "label", "text"])
    if (r.kind !== "selection" && r.kind !== "file" && r.kind !== "note") throw new IpcValidationError("context kind must be selection, file or note")
    return { kind: r.kind, label: text(r.label, "label", 200), text: text(r.text, "text", LIMITS.input) }
  })
}

const FORBIDDEN_HISTORY_KEYS = new Set([
  "pat", "token", "authorization", "cookie", "secret", "key", "pin",
  "origin", "url", "agenturl", "headers", "apikey", "password",
])

function assertNoForbiddenHistoryKeys(value: unknown, depth = 0): void {
  if (depth > 16 || value === null || typeof value !== "object") return
  if (Array.isArray(value)) {
    for (const item of value) assertNoForbiddenHistoryKeys(item, depth + 1)
    return
  }
  for (const [k, v] of Object.entries(value as Rec)) {
    if (FORBIDDEN_HISTORY_KEYS.has(k.toLowerCase())) throw new IpcValidationError(`Unexpected field '${k}' in A2A history`)
    assertNoForbiddenHistoryKeys(v, depth + 1)
  }
}

/** The shape of `window.flybots`, implemented by the preload script. Every call resolves to a Result, never rejects. */
export interface FlybotsApi {
  pmLink?(command: Payloads[typeof CHANNELS.pmLink]): Promise<Result<Responses[typeof CHANNELS.pmLink]>>
  pmHub?(command: Payloads[typeof CHANNELS.pmHub]): Promise<Result<Responses[typeof CHANNELS.pmHub]>>
  pmHubChat?(input: Payloads[typeof CHANNELS.pmHubChat]): Promise<Result<Responses[typeof CHANNELS.pmHubChat]>>
  status(): Promise<Result<AppStatus>>
  /** Switches the main window between the QCA workspace ("qca") and the complete local VoxLoom app ("local"). The main process loads the page; the renderer never names a URL. */
  appPage(page: AppPage, section?: "agent-links"): Promise<Result<{ page: AppPage }>>
  /** Tells the main process how many things have new activity, for the badge on the app icon. One whole number, nothing else. */
  reportUnread(count: number): Promise<Result<undefined>>
  fullscreenStatus(): Promise<Result<boolean>>
  exitFullscreen(): Promise<Result<undefined>>
  onFullscreenChanged(listener: (fullscreen: boolean) => void): () => void
  bots(activeBotId?: string): Promise<Result<BotView[]>>
  agents(botId: string): Promise<Result<AgentView[]>>
  pzone(botId: string, agent: AgentTarget, command: PlazaCommand): Promise<Result<PlazaView>>
  conversations(botId: string): Promise<Result<ConversationView[]>>
  conversationRuns(botId: string, conversationId: string): Promise<Result<TurnView[]>>
  /** `attachClipboard` is served to the quick-ask window only: the main process reads the clipboard at send time. */
  startRun(botId: string, input: { agent: AgentTarget; input: string; conversation: string; attachClipboard?: true; management?: boolean; images?: string[] }): Promise<Result<RunStartView>>
  getRun(botId: string, runId: string): Promise<Result<RunViewModel>>
  /** Subscribe with `onRun` first, then `attachRun`: the main process replays the run from its first event. */
  attachRun(botId: string, runId: string): Promise<Result<null>>
  reply(botId: string, runId: string, input: { expectedRevision: number; message: string }): Promise<Result<RunViewModel>>
  steer(botId: string, runId: string, input: { inputId: string; message: string }): Promise<Result<Responses[typeof CHANNELS.runsSteer]>>
  approve(botId: string, runId: string, approvalId: string, input: { expectedRevision: number; decision: ApprovalDecision; where?: PlaceChoice }): Promise<Result<RunViewModel>>
  cancel(botId: string, runId: string): Promise<Result<RunViewModel>>
  /** What a run did so far (thinking, tool calls, calls to other Agents), from `after` on. Only for a bot whose capabilities say `activity`. */
  runActivity(botId: string, runId: string, after?: number): Promise<Result<RunActivityView>>
  /** Compact numeric usage & timing telemetry for the active conversation's runs (hit ratio, context occupancy, token rates). */
  runMetrics(botId: string, ownerAccountId: string, runIds: string[]): Promise<Result<RunMetricsView>>
  agentExchanges(agent: AgentTarget, botId?: string): Promise<Result<AgentExchangeView[]>>
  openExternal(url: string): Promise<Result<null>>
  retrySidecar(botId?: string): Promise<Result<AppStatus>>
  restartSidecar(): Promise<Result<AppStatus>>
  /** Adds a server (an ssh destination) whose bots run there. The user confirms it in a system dialog. */
  peerConnections(): Promise<Result<PeerConnectionsView>>
  setServerPeerPair(input: { firstBotId: string; secondBotId: string; enabled: boolean }): Promise<Result<null>>
  setQcaPeerHost(input: { botId: string; serverId: string | null }): Promise<Result<null>>
  addServer(input: { host: string; name?: string; home?: true }): Promise<Result<BotView>>
  setMainComputer(botId: string): Promise<Result<AppStatus>>
  stopResidentEngine(botId: string): Promise<Result<AppStatus>>
  setComputerAccess(allowed: boolean): Promise<Result<AppStatus>>
  setDesktopTools(on: boolean): Promise<Result<AppStatus>>
  chooseComputer(choice: string): Promise<Result<AppStatus>>
  forgetComputer(id: string): Promise<Result<AppStatus>>
  accountSignIn(input: { origin?: string; username: string; register?: true }): Promise<Result<SecureOpenOutcome>>
  /** Signs in with the code another computer of the account shows. */
  accountSignInWithCode(code: string): Promise<Result<AppStatus>>
  /** A code that signs one more computer or phone in. On a computer that others cannot sign in to yet, a native confirmation opens that first. */
  newSignInCode(): Promise<Result<SignInCodeView>>
  /** Whether the code shown last was used, and by which computer. */
  signInCodeState(): Promise<Result<SignInCodeState>>
  accountSignOut(): Promise<Result<AppStatus>>
  /** The names of this computer's Agents that a merge would bring into the account. */
  accountMergePlan(): Promise<Result<{ agents: string[] }>>
  /** Starts it; `AppStatus.merge` tells how it goes. */
  mergeIntoAccount(): Promise<Result<AppStatus>>
  /** Whether the account's Agents are kept on this computer too. */
  setAccountBackup(on: boolean): Promise<Result<AppStatus>>
  /** Brings the copies here up to date; answers when that is over. */
  backUpAccount(): Promise<Result<AppStatus>>
  /** Brings what was said here while the account was away into the account; answers when that is over. */
  bringBackFromAway(): Promise<Result<AppStatus>>
  upgradeBackups(): Promise<Result<UpgradeBackupsView>>
  restoreUpgradeBackup(id: string): Promise<Result<UpgradeBackupsView>>
  deleteUpgradeBackup(id: string): Promise<Result<UpgradeBackupsView>>
  accountHost(): Promise<Result<AccountHostView>>
  openAccountHost(origin: string): Promise<Result<AccountHostView>>
  closeAccountHost(): Promise<Result<AccountHostView>>
  setAccountHostPassword(): Promise<Result<SecureOpenOutcome>>
  addBot(input: AddBotPayload): Promise<Result<BotView>>
  qcaCatalog(input?: QcaRegionInput): Promise<Result<QcaCatalog & { region: QcaRegion }>>
  qcaCredential(input: QcaRegionInput): Promise<Result<SecureOpenOutcome>>
  setupQca(input: QcaSetup): Promise<Result<BotView>>
  removeBot(botId: string): Promise<Result<null>>
  revokeCollabGrant(botId: string): Promise<Result<null>>
  testBot(target: BotTestPayload): Promise<Result<BotTestResult>>
  getSettings(): Promise<Result<SettingsView>>
  checkForUpdates(): Promise<Result<null>>
  getUpdateStatus(): Promise<Result<ReleaseUpdateView>>
  checkReleaseUpdate(): Promise<Result<ReleaseUpdateView>>
  downloadReleaseUpdate(): Promise<Result<ReleaseUpdateView>>
  openReleasePage(): Promise<Result<null>>
  onUpdateChanged(listener: (view: ReleaseUpdateView) => void): () => void
  updateSettings(patch: SettingsPatch): Promise<Result<SettingsView>>
  quickLoad(): Promise<Result<QuickPrefs>>
  quickSave(prefs: QuickPrefs): Promise<Result<null>>
  /** Only the number of characters on the clipboard: its text never reaches the page. */
  quickClipboardChars(): Promise<Result<{ chars: number }>>
  quickHide(): Promise<Result<null>>
  quickResize(height: number): Promise<Result<null>>
  quickOpenInFlybots(target: OpenTarget): Promise<Result<null>>
  /** Brings the chat window forward without naming a conversation. */
  quickShowMain(): Promise<Result<null>>
  /** Asks the main process to save the Agent as a `.vxagent` file through a native save dialog: the page gets the outcome, not the bytes. */
  exportAgent(payload: BundleExportPayload): Promise<Result<BundleExportOutcome>>
  publishA2a(agent: AgentTarget & { rotate?: boolean }): Promise<Result<A2aPublishOutcome>>
  detectCardClipboard(): Promise<Result<{ kind: "a2a" | "contact" | "group" | "pm" | "empty" | "unknown" }>>
  refreshA2aShare(handle: string, revision: number): Promise<Result<A2aShareFrame | null>>
  copyA2aShare(handle: string): Promise<Result<null>>
  saveA2aShareFile(handle: string): Promise<Result<A2aShareSaveOutcome>>
  cancelA2aShare(handle: string): Promise<Result<null>>
  importA2a(): Promise<Result<BotView>>
  previewA2aImport(source: A2aImportSourcePayload): Promise<Result<A2aImportPreviewOutcome>>
  confirmA2aImport(input: { handle: string; name: string; allowPrivate: boolean }): Promise<Result<A2aImportConfirmOutcome>>
  cancelA2aImport(handle: string): Promise<Result<null>>
  refreshA2aAgent(botId: string, ref: string): Promise<Result<AgentView>>
  removeA2aAgent(botId: string, ref: string): Promise<Result<null>>
  listA2aInvites(botId: string): Promise<Result<A2aInvitesOutcome>>
  updateA2aInvite(botId: string, tokenId: string, patch: A2aInvitePatchView): Promise<Result<A2aInviteView>>
  revokeA2aInvite(botId: string, tokenId: string): Promise<Result<null>>
  listA2aInbox(botId: string, agent: AgentTarget, options?: { limit?: number; after?: string; caller?: string }): Promise<Result<A2aInboxListOutcome>>
  getA2aInboxExchange(botId: string, agent: AgentTarget, taskId: string): Promise<Result<A2aInboxExchangeView>>
  getA2aInboundPolicy(botId: string): Promise<Result<A2aInboundPolicyOutcome>>
  setA2aInboundPolicy(botId: string, patch: A2aInboundPolicyPatchView): Promise<Result<A2aInboundPolicyView>>
  migrateLegacyA2a(botId: string): Promise<Result<A2aMigrateOutcome>>
  listA2aGrants(botId: string, agent: AgentTarget): Promise<Result<A2aGrantsOutcome>>
  /** Replaces what one outside caller may do. The main process asks in a native dialog before anything is opened. */
  setA2aGrant(botId: string, agent: AgentTarget, caller: string, grant: A2aGrantInputView): Promise<Result<A2aGrantSaveOutcome>>
  /** Native open dialog, then the plan of what importing the chosen file would create. The bytes stay in the main process under `handle`. */
  importPreview(botId: string): Promise<Result<BundlePreviewOutcome>>
  importConfirm(handle: string, confirm: string): Promise<Result<BundleConfirmOutcome>>
  importCancel(handle: string): Promise<Result<null>>
  /** Configuration Changes of a VoxLoom bot (revision 4). `state` defaults to what is waiting. The page never names a tool or passes arguments. */
  changes(botId: string, state?: ChangeStateName): Promise<Result<ChangeView[]>>
  change(botId: string, changeId: string): Promise<Result<ChangeView>>
  /** `digest` is the one the card showed; the server refuses a decision on anything else (the outcome then carries the current Change). `approve_always` also asks for a standing approval of the shown scope (design D5). */
  decideChange(botId: string, changeId: string, input: { decision: ApprovalDecision; digest: string; where?: PlaceChoice }): Promise<Result<ChangeActionOutcome>>
  undoChange(botId: string, changeId: string): Promise<Result<ChangeActionOutcome>>
  /** Standing approvals of a VoxLoom bot (design D5): listed, revoked and given an expiry in Settings. The page never names a control tool. */
  listStandingApprovals(botId: string): Promise<Result<StandingListOutcome>>
  revokeStandingApproval(botId: string, approvalId: string): Promise<Result<StandingListOutcome>>
  /** `ttlSeconds`: whole seconds from now (60 to a year), or null for "until revoked". The answer is the list as it stands after. */
  setStandingApprovalTtl(botId: string, approvalId: string, ttlSeconds: number | null): Promise<Result<StandingListOutcome>>
  /** Which conversations have their management switch off (a per-viewer convenience; default on). */
  /** Creates an Agent (a starter persona is built in the main process) and, when skills are named, attaches them. A failure before the Agent exists is an error and nothing was created. */
  createAgent(input: NewAgentPayload): Promise<Result<NewAgentOutcome>>
  /** Permanently deletes an owned local Agent on VoxLoom (or removes a legacy ACP bot) after owner confirmation. */
  deleteAgent(botId: string, ref: string): Promise<Result<null>>
  attachSkills(botId: string, ref: string, skills: string[]): Promise<Result<NewAgentOutcome>>
  /** The icon shown for an Agent in this app (kept by the main process in settings.json); null: the default. */
  setAgentIcon(botId: string, ref: string, icon: string | null): Promise<Result<null>>
  /** Pins an Agent to one of the listed models, or (null) lets it follow the default again. */
  setAgentModel(botId: string, ref: string, model: string | null): Promise<Result<AgentModelOutcome>>
  /** Sets an Agent's thinking effort (a level its model offers, `auto`, or null for the model default). */
  setAgentEffort(botId: string, ref: string, effort: string | null): Promise<Result<AgentEffortOutcome>>
  /** The owner's installed library skills (name, description, access level). */
  librarySkills(botId: string): Promise<Result<SkillsListOutcome>>
  inspectLibrarySkill(botId: string, name: string): Promise<Result<SkillInspectOutcome>>
  listAgentSkills(botId: string, agent: AgentTarget): Promise<Result<AgentSkillsOutcome>>
  installSkill(input: SkillInstallInput): Promise<Result<SkillInstallOutcome>>
  pickLocalSkillFolder(botId: string, target: SkillInstallTarget, force?: boolean): Promise<Result<SkillPickLocalOutcome>>
  updateLibrarySkill(botId: string, name: string): Promise<Result<SkillInstallOutcome>>
  removeLibrarySkill(botId: string, name: string): Promise<Result<null>>
  detachAgentSkills(botId: string, ref: string, skills: string[]): Promise<Result<null>>
  removeAgentSkill(botId: string, ref: string, name: string): Promise<Result<null>>
  listSkillSourceHosts(botId: string): Promise<Result<SkillSourceHostsOutcome>>
  setSkillSourceHosts(botId: string, hosts: string[]): Promise<Result<SkillSourceHostsOutcome>>
  listMcpServers(botId: string): Promise<Result<McpListOutcome>>
  testMcpServer(botId: string, serverId: string): Promise<Result<McpTestOutcome>>
  addMcpServer(input: McpAddInput): Promise<Result<McpAddOutcome>>
  updateMcpServer(input: McpUpdateInput): Promise<Result<McpUpdateOutcome>>
  rotateMcpCredentials(botId: string, serverId: string): Promise<Result<McpRotateCredentialsOutcome>>
  removeMcpServer(botId: string, serverId: string): Promise<Result<null>>
  setMcpAgentMounts(botId: string, serverId: string, agentRefs: string[]): Promise<Result<McpMountResult>>
  marketplaceSearch(input: MarketplaceSearchInput): Promise<Result<MarketplaceSearchView>>
  marketplaceApply(input: MarketplaceSelection): Promise<Result<MarketplaceApplyView>>
  /** Which conversations are in setup mode (kept by the main process, which attaches the interview note to their runs). */
  onboarding(): Promise<Result<OnboardingState>>
  setOnboarding(conversationId: string, on: boolean): Promise<Result<OnboardingState>>
  /** Add a model (design D4): the form's fields as the server describes them, then the non-secret values. The key is typed in the secure-input window, never here. */
  modelSpec(botId: string): Promise<Result<ModelSpecOutcome>>
  discoverLocalModels(): Promise<Result<LocalModelChoice[]>>
  discoverProviderModels(baseUrl: string, apiFormat?: string, apiKey?: string): Promise<Result<ProviderDiscoveryOutcome>>
  useLocalModel(choice: LocalModelChoice): Promise<Result<ModelAddedView>>
  addModel(botId: string, values: ModelAddValues): Promise<Result<ModelAddOutcome>>
  connectTOne(botId: string): Promise<Result<ModelAddOutcome>>
  /** The models a new Agent can be given, or why this server cannot say. */
  listModels(botId: string): Promise<Result<ModelListOutcome>>
  setDefaultModel(botId: string, modelId: string): Promise<Result<DefaultModelOutcome>>
  listProviders(botId: string): Promise<Result<ProvidersListOutcome>>
  discoverStoredProvider(botId: string, providerId: string): Promise<Result<ProviderDiscoveryOutcome>>
  updateProvider(input: { botId: string; providerId: string; label: string; baseUrl: string; apiFormat: "openai" | "openai-responses" | "anthropic"; models: string[]; sharedModels?: string[]; modelCapabilities?: import("./model.ts").DeclaredModelCapabilities; revision?: number }): Promise<Result<ProvidersListOutcome>>
  rotateProviderKey(botId: string, providerId: string, revision?: number): Promise<Result<ProviderRotateKeyOutcome>>
  removeProvider(botId: string, providerId: string, revision?: number): Promise<Result<ProvidersListOutcome>>
  voiceSettings(): Promise<Result<VoiceSettingsView>>
  /** Saves a realtime voice provider; a new one, or one whose address moved, first asks for its key in the secure-input window. */
  saveVoiceProvider(input: VoiceProviderInput): Promise<Result<VoiceSaveOutcome>>
  changeVoiceKey(id: string): Promise<Result<VoiceSaveOutcome>>
  removeVoiceProvider(id: string): Promise<Result<VoiceSettingsView>>
  setDefaultVoice(current: VoiceDefault): Promise<Result<VoiceSettingsView>>
  refreshVoiceModels(id: string): Promise<Result<VoiceRefreshResult>>
  startVoice(input: { agentName: string; recap: string }): Promise<Result<VoiceStarted>>
  voiceAudio(callId: string, pcm: string): Promise<Result<null>>
  voicePlayed(callId: string, itemId: string, ms: number): Promise<Result<null>>
  voiceAnswer(callId: string, askId: string, text: string): Promise<Result<null>>
  stopVoice(callId: string): Promise<Result<null>>
  onVoice(listener: (event: VoiceEvent) => void): () => void
  onPmHub(listener: (snapshot: import("./pm-hub-types.ts").PmHubSnapshot) => void): () => void
  onPmHubChat?(listener: (payload: { contactId: string; snapshot: PmChatSnapshot }) => void): () => void
  listImagegenProviders(botId: string): Promise<Result<ImagegenProvidersListOutcome>>
  addImagegenProvider(input: Payloads[typeof CHANNELS.imagegenAdd]): Promise<Result<ImagegenKeyOutcome>>
  updateImagegenProvider(input: Payloads[typeof CHANNELS.imagegenUpdate]): Promise<Result<ImagegenProvidersListOutcome>>
  rotateImagegenProviderKey(botId: string, providerId: string, revision?: number): Promise<Result<ImagegenKeyOutcome>>
  removeImagegenProvider(botId: string, providerId: string, revision?: number): Promise<Result<ImagegenProvidersListOutcome>>
  setDefaultImagegen(botId: string, providerId?: string, model?: string): Promise<Result<ImagegenProvidersListOutcome>>
  listSchedules(botId: string, agentId?: string): Promise<Result<SchedulesListOutcome>>
  dingTalkDuties(request: DutyRequest): Promise<Result<DutyResult>>
  /** The DingTalk conversation robots of an engine and the chats each answers. */
  listDingTalkRobots(botId: string): Promise<Result<RobotView[]>>
  getDingTalkRobotChat(botId: string, conversation: string): Promise<Result<RobotChatDetailView>>
  /** The robot starts this chat over: an empty context and notebook. The page asks first; the earlier record stays. */
  clearDingTalkRobotChat(botId: string, conversation: string): Promise<Result<RobotChatDetailView>>
  listTwinDrafts(botId: string, options?: { status?: TwinDraftStatusView }): Promise<Result<TwinDraftsListOutcome>>
  decideTwinDraft(input: { botId: string; draftId: string; revision: number; digest: string; decision: "approve" | "reject"; text?: string }): Promise<Result<TwinDraftViewModel>>
  schedule(request: import("./model.ts").ScheduleRequest): Promise<Result<import("./model.ts").ScheduleDetailView | null>>
  listWatches(botId: string, options?: { agentId?: string; status?: "active" | "all" }): Promise<Result<WatchesListOutcome>>
  checkWatch(botId: string, watchId: string): Promise<Result<WatchViewModel>>
  cancelWatch(botId: string, watchId: string): Promise<Result<WatchViewModel>>
  startMcpOAuth(botId: string, serverId: string): Promise<Result<McpOAuthStartOutcome>>
  mcpOAuthStatus(botId: string, serverId: string): Promise<Result<McpOAuthStatusOutcome>>
  /** Opens the secure-input window for a pending Change with fields. */
  openSecureInput(botId: string, changeId: string): Promise<Result<SecureOpenOutcome>>
  /** Secure-input window only. `secureSubmit` hands the typed values to the main process once; the page keeps nothing of them afterwards. */
  secureRequest(): Promise<Result<SecureRequestView | null>>
  secureSubmit(requestId: string, values: Record<string, string>): Promise<Result<SecureSubmitOutcome>>
  secureCancel(requestId: string): Promise<Result<null>>
  /** Secure-input window only: the main process opens a native file dialog and reads the file; the page learns its name and size, never its path or bytes. */
  secureChooseFile(requestId: string, field: string): Promise<Result<SecureChooseFileOutcome>>
  secureClearFile(requestId: string, field: string): Promise<Result<null>>
  /** The built-in input method's data files (both chat pages): names are validated here, the bytes come from the main process. */
  imeAsset(name: ImeAssetName): Promise<Result<ImeAssetView>>

  /** Group chat (chat window only; design 2026-11-25-group-chat.md, G1). */
  listGroups(): Promise<Result<GroupSummaryView[]>>
  groupLinks(): Promise<Result<GroupLinksView>>
  moveGroup(groupId: string, to: string): Promise<Result<GroupDetailView>>
  takeOverGroup(groupId: string, to: string): Promise<Result<GroupDetailView>>
  withdrawGroupPost(botId: string, groupId: string, eventId: string): Promise<Result<GroupDetailView>>
  /** Stop: ends what is running in the group (any member may). `pending`: handed to the group's home through a copy. */
  stopGroup(botId: string, groupId: string): Promise<Result<GroupStopView>>
  /** Friends by username (chat window only). `botId` is the VoxLoom a request is on, from `FriendsView.places`. */
  friends(): Promise<Result<FriendsView>>
  /** Puts this person's address on that server (`FriendPlace.address`) on the clipboard. */
  copyFriendAddress(botId: string): Promise<Result<null>>
  askFriend(botId: string, input: { username: string; note?: string }): Promise<Result<FriendAsked>>
  acceptFriend(botId: string, requestId: string): Promise<Result<FriendAsked>>
  removeFriendRequest(botId: string, requestId: string): Promise<Result<FriendsView>>
  blockFriend(botId: string, username: string, on: boolean): Promise<Result<FriendsView>>
  /** Teams (chat window only). `botId` is the VoxLoom a team lives on, from `TeamsView.places`. A team code never reaches the page. */
  listTeams(): Promise<Result<TeamsView>>
  createTeam(botId: string, input: { name: string; description?: string }): Promise<Result<TeamsView & { created: string }>>
  leaveTeam(botId: string, teamId: string): Promise<Result<TeamsView | { cancelled: true }>>
  teamCode(botId: string, teamId: string): Promise<Result<TeamCodeInfo | null>>
  copyTeamCode(botId: string, teamId: string, reset: boolean): Promise<Result<TeamCodeCopied | { cancelled: true }>>
  revokeTeamCode(botId: string, teamId: string): Promise<Result<(TeamsView & { removed: number }) | { cancelled: true }>>
  /** Looks for a team code in the clipboard. */
  readTeamCode(): Promise<Result<TeamReadOutcome>>
  discardTeamCode(handle: string): Promise<Result<null>>
  joinTeam(handle: string): Promise<Result<TeamsView & { joined: string }>>
  signInForTeam(handle: string, input: { username: string; register: boolean }): Promise<Result<SecureOpenOutcome>>
  disconnectTeamServer(): Promise<Result<TeamsView | { cancelled: true }>>
  removeTeamMember(botId: string, teamId: string, accountId: string): Promise<Result<TeamsView | { cancelled: true }>>
  setTeamRole(botId: string, teamId: string, accountId: string, role: "admin" | "member"): Promise<Result<TeamsView>>
  openTeamBot(botId: string, teamId: string, agentId: string, dailyRuns?: number): Promise<Result<TeamsView>>
  closeTeamBot(botId: string, teamId: string, agent: AgentTarget): Promise<Result<TeamsView>>
  askTeamBot(botId: string, teamId: string, agent: AgentTarget, input: { message: string; conversationId?: string }): Promise<Result<ContactPeerAskOutcome>>
  /** Contacts with people on other computers (chat window only; C1). A card never reaches the page: `copyContactCard` copies it in the main process. */
  listContacts(): Promise<Result<ContactsView>>
  syncContacts(): Promise<Result<ContactsView>>
  acceptContact(contactId: string): Promise<Result<ContactsView>>
  declineContact(contactId: string): Promise<Result<ContactsView>>
  /** `cancelled`: the person said no in the native confirmation. */
  removeContact(contactId: string): Promise<Result<ContactsView | { cancelled: true }>>
  createContactCard(input: { note?: string; expiresInDays?: number; reusable?: boolean; rotate?: boolean }): Promise<Result<ContactCardOutcome>>
  copyContactCard(handle: string): Promise<Result<null>>
  discardContactCard(handle: string): Promise<Result<null>>
  contactCards(): Promise<Result<ContactCardsView>>
  revokeContactCard(inviteId: string): Promise<Result<ContactCardsView>>
  previewContactCard(source: Payloads[typeof CHANNELS.contactsPreview]["source"]): Promise<Result<ContactPreviewOutcome>>
  connectContact(handle: string, allowPrivate: boolean): Promise<Result<ContactsView>>
  /** Asks somebody on a server this person is not on, as `username@address`. */
  requestContact(input: { address: string; note?: string }): Promise<Result<ContactsView>>
  openContactChat(contactId: string): Promise<Result<ContactChatOutcome>>
  contactGrants(contactId: string): Promise<Result<ContactGrantsView>>
  setContactGrants(contactId: string, input: ContactGrantsInput): Promise<Result<ContactGrantsView>>
  contactPeerAgents(contactId: string): Promise<Result<ContactPeerAgentView[]>>
  askContactPeerAgent(contactId: string, agentId: string, input: { message: string; conversationId?: string }): Promise<Result<ContactPeerAskOutcome>>
  inviteContactToGroup(contactId: string, input: { groupId: string; note?: string; expiresInDays?: number }): Promise<Result<ContactGroupInviteRowView>>
  contactGroupInvites(): Promise<Result<ContactGroupInvitesView>>
  acceptContactGroupInvite(inviteId: string, input: { agents: AgentTarget[]; asHumanOnly: boolean }): Promise<Result<ContactGroupInviteAcceptOutcome>>
  declineContactGroupInvite(inviteId: string): Promise<Result<ContactGroupInvitesView>>
  inviteToGroup(botId: string, groupId: string, input: { note?: string; expiresInDays?: number; reusable?: boolean; rotate?: boolean }): Promise<Result<InviteOutcome>>
  copyGroupInvite(handle: string): Promise<Result<null>>
  discardGroupInvite(handle: string): Promise<Result<null>>
  groupInvitations(botId: string, groupId: string): Promise<Result<InvitationsView>>
  revokeGroupInvitation(botId: string, groupId: string, invitationId: string): Promise<Result<InvitationsView>>
  previewGroupInvitation(input: Payloads[typeof CHANNELS.groupsJoinPreview]): Promise<Result<JoinPreviewOutcome>>
  acceptGroupInvitation(input: Payloads[typeof CHANNELS.groupsJoinAccept]): Promise<Result<JoinResult>>
  declineGroupInvitation(handle: string): Promise<Result<null>>
  groupPeople(botId: string, groupId: string): Promise<Result<GroupPersonView[]>>
  setGroupPersonRole(botId: string, groupId: string, person: string, role: PersonRole): Promise<Result<GroupPersonView[]>>
  removeGroupPerson(botId: string, groupId: string, person: string): Promise<Result<{ people: GroupPersonView[]; note: string }>>
  leaveGroup(botId: string, groupId: string): Promise<Result<{ state: "left" | "pending" }>>
  addMyGroupAgents(botId: string, groupId: string, agents: AgentTarget[]): Promise<Result<{ state: "added" | "pending"; people: GroupPersonView[] }>>
  removeMyGroupAgent(botId: string, groupId: string, agent: AgentTarget): Promise<Result<{ state: "removed" | "pending"; people: GroupPersonView[] }>>
  groupAgentControls(botId: string, groupId: string, agent: AgentTarget): Promise<Result<AgentControlsState>>
  setGroupAgentControls(botId: string, groupId: string, agent: AgentTarget, controls: AgentControlsView): Promise<Result<AgentControlsState>>
  groupDrafts(botId: string, groupId: string, agent: AgentTarget): Promise<Result<GroupDraftView[]>>
  heldGroupDrafts(): Promise<Result<Record<string, number>>>
  decideGroupDraft(botId: string, groupId: string, agent: AgentTarget, grantSeq: number, decision: "approve" | "reject"): Promise<Result<{ state: "approved" | "rejected" }>>
  getGroup(botId: string, groupId: string): Promise<Result<GroupDetailView>>
  createGroup(botId: string, input: { name: string; agents: AgentTarget[]; routing?: GroupRoutingView }): Promise<Result<GroupDetailView>>
  updateGroup(botId: string, groupId: string, patch: { name?: string; routing?: GroupRoutingView; waitSeconds?: number; files?: GroupFilesPatch }): Promise<Result<GroupDetailView>>
  deleteGroup(botId: string, groupId: string): Promise<Result<null>>
  addGroupAgents(botId: string, groupId: string, agents: AgentTarget[]): Promise<Result<GroupDetailView>>
  removeGroupAgent(botId: string, groupId: string, agent: AgentTarget): Promise<Result<GroupDetailView>>
  postGroupMessage(botId: string, groupId: string, input: { eventId: string; text: string; mentions?: AgentTarget[]; replyTo?: string; attachments?: string[] }): Promise<Result<GroupPostView>>
  groupHistory(botId: string, groupId: string, page: { after?: number; before?: number; limit?: number }): Promise<Result<GroupHistoryView>>
  readGroup(botId: string, groupId: string, seq: number): Promise<Result<GroupReadView>>
  /** Subscribe with `onGroupEvent` first, then open: the main process replays the newest events (or those after `after`) and goes on live. */
  openGroup(botId: string, groupId: string, after?: number): Promise<Result<null>>
  closeGroup(botId: string, groupId: string): Promise<Result<null>>
  /** The run of a turn waiting for you, as an ordinary run view without its id; `not_found` when the turn is no longer waiting. */
  qcaGroupTargets(): Promise<Result<QcaGroupTargetView[]>>
  getGroupWaiting(botId: string, groupId: string, wait: { agent: AgentTarget; grantSeq: number }): Promise<Result<GroupWaitingView>>
  decideGroupWaiting(botId: string, groupId: string, wait: { agent: AgentTarget; grantSeq: number }, input: { approvalId: string; expectedRevision: number; decision: "approve" | "reject" }): Promise<Result<GroupWaitingView>>
  replyGroupWaiting(botId: string, groupId: string, wait: { agent: AgentTarget; grantSeq: number }, input: { expectedRevision: number; message: string }): Promise<Result<GroupWaitingView>>
  /** Group memory (phase G3). */
  decideGroupPin(botId: string, groupId: string, pinId: string, decision: "confirm" | "reject"): Promise<Result<GroupDetailView>>
  removeGroupPin(botId: string, groupId: string, pinId: string): Promise<Result<GroupDetailView>>
  getGroupMemory(botId: string, groupId: string): Promise<Result<GroupMemoryOverview>>
  setGroupMemory(botId: string, groupId: string, input: { policy: GroupMemoryPolicy } | { agent: AgentTarget; promote?: PromoteSetting; onLeave?: OnLeaveSetting }): Promise<Result<GroupMemoryOverview>>
  forgetGroupMemory(botId: string, groupId: string, agent: AgentTarget, alsoPromoted: boolean): Promise<Result<ForgetView>>
  getDreamReport(botId: string, agent: AgentTarget): Promise<Result<DreamReportView | null>>
  decideDream(botId: string, agent: AgentTarget, input: DreamDecisionInput): Promise<Result<DreamDecisionView>>
  setMemoryShareable(botId: string, agent: AgentTarget, entryId: string, shareable: string | null): Promise<Result<{ entryId: string; shareable: string | null }>>
  /** Personal memory inspection & management (chat window only). */
  listPersonalMemory(botId: string, agent: AgentTarget): Promise<Result<PersonalMemoryListView>>
  rememberPersonalMemory(botId: string, agent: AgentTarget, input: { text: string; scope: PersonalMemoryScopeChoice }): Promise<Result<PersonalMemoryMutationView>>
  editPersonalMemory(botId: string, agent: AgentTarget, input: { candidateId: string; content: string; expectedRevision: number }): Promise<Result<PersonalMemoryMutationView>>
  confirmPersonalMemory(botId: string, agent: AgentTarget, input: { candidateId: string; expectedRevision: number; use?: PersonalMemoryUse }): Promise<Result<PersonalMemoryMutationView>>
  forgetPersonalMemory(botId: string, agent: AgentTarget, input: { candidateId: string; expectedRevision: number }): Promise<Result<PersonalMemoryMutationView>>
  dreamPersonalMemory(botId: string, agent: AgentTarget): Promise<Result<PersonalMemoryDreamView>>
  /** Files and pictures (phase G4). `scope`: `group:<groupId>` or `run:<conversationId>`. The page gets handles and words, never paths or bytes. */
  attachChoose(scope: string): Promise<Result<StageResultView>>
  attachPaste(scope: string): Promise<Result<StageResultView>>
  /** The files of a drop event: the preload turns each into a path for the main process; the page never sees one. */
  attachDrop(scope: string, files: ReadonlyArray<{ readonly name: string }>): Promise<Result<StageResultView>>
  attachRemove(handle: string): Promise<Result<null>>
  attachList(scope: string): Promise<Result<StagedView[]>>
  attachPrivate(handle: string, value: boolean): Promise<Result<StagedView>>
  attachClear(scope: string): Promise<Result<null>>
  saveAttachment(handle: string): Promise<Result<Responses[typeof CHANNELS.attachSave]>>
  /** Saves several files as one ZIP the user names in a native dialog. */
  saveAttachments(handles: string[]): Promise<Result<Responses[typeof CHANNELS.attachSaveAll]>>
  openAttachment(handle: string): Promise<Result<Responses[typeof CHANNELS.attachOpen]>>
  removeAttachment(handle: string): Promise<Result<Responses[typeof CHANNELS.attachRemoveFile]>>
  onAttachProgress(listener: (progress: UploadProgressView) => void): () => void
  onGroupEvent(listener: (message: GroupStreamView) => void): () => void

  /**
   * The desktop QCA shell (main window only). Every call takes typed references and
   * validated payloads; the PAT and the gateway origin stay in the main process.
   * `submission` is the caller's idempotency key: an uncertain retry reuses it.
   */
  qcaShell: {
    addConnection(input: QcaConnectionAdd): Promise<Result<SecureOpenOutcome>>
    workspaceConnections(input: QcaIdentityConnectionTarget): Promise<Result<AgentSettingsSection>>
    openConnectionHelp(input: QcaConnectionHelpInput): Promise<Result<null>>
    agentSettings(qcaBotId: string): Promise<Result<AgentSettingsView>>
    updateAgentSettings(qcaBotId: string, change: AgentSettingsMutation): Promise<Result<AgentSettingsView>>
    catalog(input?: QcaRegionInput): Promise<Result<QcaCatalogView>>
    openCollaboration(qcaBotId: string, phase: "prepare" | "open"): Promise<Result<null>>
    createEnvironment(input: QcaEnvironmentCreate): Promise<Result<QcaEnvironmentView>>
    createBot(input: QcaBotCreate): Promise<Result<QcaBot>>
    sessions(qcaBotId: string): Promise<Result<QcaSession[]>>
    session(sessionId: string): Promise<Result<QcaSession>>
    history(sessionId: string, after?: string): Promise<Result<QcaHistory>>
    botModels(region: QcaRegion): Promise<Result<AgentModelOption[]>>
    sessionModels(qcaBotId: string): Promise<Result<AgentModelOption[]>>
    createSession(input: { qcaBotId: string; title?: string; submission: string; modelOverride?: AgentSessionModelOverride }): Promise<Result<QcaSession>>
    send(input: { sessionId: string; text: string; submission: string }): Promise<Result<QcaSession>>
    confirm(input: { sessionId: string; toolUseId: string; decision: "allow" | "deny"; submission: string }): Promise<Result<QcaSession>>
    cancel(sessionId: string, submission: string): Promise<Result<QcaSession>>
    /** Subscribe with `onQcaSession` first. `after` is the durable cursor; absent tails the stream after a fresh history read. */
    attach(sessionId: string, after?: string): Promise<Result<null>>
    detach(sessionId: string): Promise<Result<null>>
    credentialState(region: QcaRegion): Promise<Result<QcaCredentialState>>
    /** Opens the secure Qoder token window and the official token page; the PAT never passes through the page. */
    connect(region: QcaRegion): Promise<Result<QcaCredentialState>>
    disconnect(region: QcaRegion): Promise<Result<QcaCredentialState>>
    notificationState(): Promise<Result<QcaNotificationState>>
    registerNotifications(): Promise<Result<QcaNotificationState>>
    unregisterNotifications(): Promise<Result<QcaNotificationState>>
  }

  /**
   * The desktop A2A shell (main window only). The page names an imported A2A bot, its runs and text;
   * the key, the certificate pin and the Authorization header stay in the main process. `paste` reads
   * the clipboard there and returns the bot view only.
   */
  a2aPickFiles(input: { botId: string }): Promise<Result<A2aPickedFile[]>>
  a2aShowFile(input: A2aShowFile): Promise<Result<null>>
  a2aSaveFiles(input: A2aSaveFiles): Promise<Result<null>>
  a2aShell: {
    bots(): Promise<Result<A2aBot[]>>
    pmChat?(input: PmChatInput): Promise<Result<PmChatSnapshot>>
    paste(): Promise<Result<AgentImportOutcome>>
    remove(botId: string): Promise<Result<null>>
    card(botId: string): Promise<Result<A2aCardView>>
    run(input: A2aShellRunInput): Promise<Result<RunView | ConversationHistory | A2aRecentRun[]>>
    /** Subscribe with `onA2aRun` first. `detach: true` stops the run's stream for this window. */
    events(input: { botId: string; runId: string; after?: number; detach?: true }): Promise<Result<null>>
    cancel(botId: string, runId: string): Promise<Result<RunView>>
    historyRead(): Promise<Result<A2aHistoryMap>>
    historyWrite(botId: string, snapshot: A2aBotHistorySnapshot): Promise<Result<null>>
  }
  /** One A2A shell run's frames; the run id may only name its own channel. */
  onA2aRun(runId: string, listener: (message: A2aRunStreamMessage) => void): () => void

  onSecureRequested(listener: () => void): () => void
  onSecureEnded(listener: (ended: SecureEndedView) => void): () => void
  onOpenConversation(listener: (target: OpenTarget) => void): () => void
  onQuickShown(listener: () => void): () => void
  onStatus(listener: (status: AppStatus) => void): () => void
  /** Chat window only: a bot's account changed (an Agent, the models, a Change, or "read everything"). Only the narrow `AccountHint`. */
  onAccountChanged(listener: (hint: AccountHint) => void): () => void
  onRun(runId: string, listener: (message: import("./model.ts").RunStreamMessage) => void): () => void
  /** One attached QCA session's normalized frames; the session id may only name its own channel. */
  onQcaSession(sessionId: string, listener: (event: import("../qca-ui/model.ts").QcaEvent) => void): () => void
}

/** Whether the main process sends this frame's calls to the handlers: only the app's own page. */
export const isTrustedSenderUrl = (frameUrl: string | undefined, pageUrl: string): boolean => frameUrl !== undefined && frameUrl === pageUrl

/** Which of the app's pages a frame is, or null for anything else. The answer decides which channels are served. */
export function surfaceOfUrl(frameUrl: string | undefined, pages: { main: string; quick: string; secure: string; qca?: string }): Surface | null {
  if (isTrustedSenderUrl(frameUrl, pages.main)) return "main"
  if (isTrustedSenderUrl(frameUrl, pages.quick)) return "quick"
  if (isTrustedSenderUrl(frameUrl, pages.secure)) return "secure"
  if (pages.qca !== undefined && isTrustedSenderUrl(frameUrl, pages.qca)) return "qca"
  return null
}

// ---------------------------------------------------------------- desktop A2A backend proxy (Task 3)

/** The slice of `window.flybots` the desktop A2A backend proxy needs. */
export type A2aShellClient = Pick<FlybotsApi, "a2aShell" | "onA2aRun">

/**
 * The vendored `AgentBackend` shape over the a2aShell IPC. Every call goes to the main process, where
 * `A2aBot.backend()` (createA2aBackend + the keyring key + the origin-guarded, pinned fetch) does the protocol
 * work; no key, pin or header is named here. Events arrive on the run's own channel; the last iterator of a run
 * leaving detaches the window's stream. A2A has no approvals, conversation list, files or images: those say so.
 */
export function createA2aBackendProxy(client: A2aShellClient, botId: string): AgentBackend {
  const shell = client.a2aShell
  const unwrap = async <T>(pending: Promise<Result<T>>): Promise<T> => {
    const result = await pending
    if (!result.ok) throw new AgentApiError(result.error.code, result.error.message, 0)
    return result.value
  }
  const unsupported = (what: string): AgentApiError => new AgentApiError("unsupported", `${what} is not supported over A2A.`, 0)
  // Active iterators per run in this window. The window's sink and channel are shared, so detach is refcounted:
  // only the last iterator leaving tells the main process to stop pumping, and an earlier one never hangs a later one.
  const watchers = new Map<string, number>()
  async function* events(id: string, options?: EventsOptions): AsyncGenerator<LoggedRunEvent> {
    if (options?.signal?.aborted) return
    const queue: A2aRunStreamMessage[] = []
    let wake: (() => void) | null = null
    let aborted = false
    // The channel fans every frame out to all of the window's iterators, and a late subscriber's replay re-sends
    // frames the earlier ones already saw. readSeq is monotonic per run, so each iterator skips what it has yielded.
    let lastSeq = options?.after ?? Number.NEGATIVE_INFINITY
    const unsubscribe = client.onA2aRun(id, (message) => { queue.push(message); wake?.() })
    const onAbort = (): void => { aborted = true; wake?.() }
    options?.signal?.addEventListener("abort", onAbort, { once: true })
    watchers.set(id, (watchers.get(id) ?? 0) + 1)
    try {
      await unwrap(shell.events({ botId, runId: id, ...(options?.after === undefined ? {} : { after: options.after }) }))
      for (;;) {
        while (queue.length === 0 && !aborted) await new Promise<void>((resolve) => { wake = resolve })
        wake = null
        if (aborted) return
        const message = queue.shift()!
        if (message.type === "event") {
          if (message.event.readSeq <= lastSeq) continue
          lastSeq = message.event.readSeq
          yield message.event
          continue
        }
        // An end frame: a clean finish, an intentional close (`stream_closed`, e.g. cancel grace or bot removal),
        // or a real failure. Only a real failure is thrown; the other two end the iterator.
        if (message.error !== null && message.error.code !== "stream_closed") throw new AgentApiError(message.error.code, message.error.message, 0)
        return
      }
    } finally {
      unsubscribe()
      options?.signal?.removeEventListener("abort", onAbort)
      const left = (watchers.get(id) ?? 1) - 1
      if (left <= 0) {
        watchers.delete(id)
        // The last watcher stopped (end, break or abort): the main process stops pumping for this window.
        void shell.events({ botId, runId: id, detach: true })
      } else watchers.set(id, left)
    }
  }
  return {
    meta: async () => (await unwrap(shell.card(botId))).meta,
    agents: async () => (await unwrap(shell.card(botId))).agents,
    startRun: async (input: StartRunInput) => {
      if (input.files !== undefined || input.images !== undefined) throw unsupported("Sending files or images")
      const handles = input.fileRefs?.map(ref => ref.uploadId)
      return await unwrap(shell.run({ op: "start", botId, agent: input.agent, input: input.input, ...(handles?.length ? { handles } : {}), ...(input.conversation === undefined ? {} : { conversation: input.conversation }), ...(input.context === undefined ? {} : { context: input.context }) })) as RunView
    },
    getRun: async (id) => await unwrap(shell.run({ op: "get", botId, runId: id })) as RunView,
    events,
    reply: async (id, input) => await unwrap(shell.run({ op: "reply", botId, runId: id, expectedRevision: input.expectedRevision, message: input.message })) as RunView,
    approve: async () => { throw unsupported("Approvals") },
    cancel: async (id) => await unwrap(shell.cancel(botId, id)),
    conversations: async () => { throw unsupported("Listing conversations") },
    conversationRuns: async (id, options) => await unwrap(shell.run({ op: "history", botId, conversationId: id, ...(options?.limit === undefined ? {} : { limit: options.limit }) })) as ConversationHistory,
    listRecentRuns: async (options) => await unwrap(shell.run({ op: "recent", botId, ...(options?.limit === undefined ? {} : { limit: options.limit }) })) as A2aRecentRun[],
  }
}
