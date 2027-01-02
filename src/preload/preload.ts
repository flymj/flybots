// Runs in the sandboxed preload context and exposes a small typed API as `window.flybots`. It adds no logic of its own
// beyond picking channel names: the main process validates everything again, because anything in the renderer can call
// `ipcRenderer` through this bridge with arbitrary values.

import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron"
import { a2aRunChannel, CHANNELS, EVENT_ACCOUNT_CHANGED, EVENT_ATTACH_PROGRESS, EVENT_FULLSCREEN_CHANGED, EVENT_GROUP, EVENT_OPEN_CONVERSATION, EVENT_PM_HUB, EVENT_PM_HUB_CHAT, EVENT_QUICK_SHOWN, EVENT_SECURE_ENDED, EVENT_SECURE_REQUESTED, EVENT_STATUS_CHANGED, EVENT_THEME_CHANGED, EVENT_UPDATE_CHANGED, EVENT_VOICE, OPAQUE_ID, QCA_SESSION_ID, parseAccountHint, qcaSessionChannel, runChannel, type A2aRunStreamMessage, type FlybotsApi, type InvokeChannel } from "../shared/ipc.ts"
import { isTheme, themeAttribute, themeFromArguments, type Theme } from "../shared/theme.ts"
import { parseGroupStreamView } from "../shared/groups.ts"
import { ATTACHMENT_HANDLE, type UploadProgressView } from "../shared/attachments.ts"

import type { AppStatus, OpenTarget, ReleaseUpdateView, Result, RunStreamMessage, SecureEndedView } from "../shared/model.ts"
import type { VoiceEvent } from "../shared/voice.ts"
import type { QcaEvent } from "../qca-ui/model.ts"

// The colour theme, before the page paints: the main process names it in this window's arguments (`additionalArguments`,
// so the secure-input window needs no channel for it) and later changes arrive as `EVENT_THEME_CHANGED`. Only `data-theme`
// on <html> is touched; nothing about the theme is exposed to the page.
// This project's node tsconfig has no DOM lib, so the few page objects used here are typed by hand.
interface PageRoot { setAttribute(name: string, value: string): void; removeAttribute(name: string): void }
interface PageDocument { documentElement: PageRoot | null }
interface PageWatcher { observe(target: PageDocument, options: { childList: boolean }): void; disconnect(): void }
const page = globalThis as unknown as { document: PageDocument; MutationObserver: new (callback: () => void) => PageWatcher }
function applyTheme(root: PageRoot, theme: Theme): void {
  const value = themeAttribute(theme)
  if (value === null) root.removeAttribute("data-theme"); else root.setAttribute("data-theme", value)
}
let currentTheme: Theme = themeFromArguments(process.argv)
function showTheme(): void {
  try {
    const root = page.document.documentElement
    if (root !== null) { applyTheme(root, currentTheme); return }
    // At the start of the document there is no <html> yet: wait for it (before any paint) instead of for the page's load.
    const watcher = new page.MutationObserver(() => {
      const found = page.document.documentElement
      if (found !== null) { watcher.disconnect(); applyTheme(found, currentTheme) }
    })
    watcher.observe(page.document, { childList: true })
  } catch { /* the page keeps the system palette */ }
}
showTheme()
ipcRenderer.on(EVENT_THEME_CHANGED, (_event: IpcRendererEvent, theme: unknown) => { if (isTheme(theme)) { currentTheme = theme; showTheme() } })

const call = <T>(channel: InvokeChannel, payload?: unknown): Promise<Result<T>> =>
  ipcRenderer.invoke(channel, payload).catch(() => ({ ok: false, error: { code: "unavailable", message: "The app's main process did not answer." } }))

const api: FlybotsApi = {
  ...(process.platform === "darwin" && { pmLink: (command) => call(CHANNELS.pmLink, command) }),
  pmHub: (command) => call(CHANNELS.pmHub, command),
  pmHubChat: (input) => call(CHANNELS.pmHubChat, input),
  status: () => call(CHANNELS.appStatus),
  appPage: (page, section) => call(CHANNELS.appPage, { page, ...(section && { section }) }),
  reportUnread: (count) => call(CHANNELS.unreadReport, { count }),
  fullscreenStatus: () => call(CHANNELS.fullscreenStatus),
  exitFullscreen: () => call(CHANNELS.fullscreenExit),
  onFullscreenChanged(listener) {
    const wrapped = (_event: IpcRendererEvent, fullscreen: unknown): void => { if (typeof fullscreen === "boolean") listener(fullscreen) }
    ipcRenderer.on(EVENT_FULLSCREEN_CHANGED, wrapped)
    return () => { ipcRenderer.removeListener(EVENT_FULLSCREEN_CHANGED, wrapped) }
  },
  bots: (botId) => call(CHANNELS.botsList, botId === undefined ? {} : { botId }),
  agents: (botId) => call(CHANNELS.agentsList, { botId }),
  pzone: (botId, agent, command) => call(CHANNELS.pzone, { botId, agent, command }),
  conversations: (botId) => call(CHANNELS.conversationsList, { botId }),
  conversationRuns: (botId, conversationId) => call(CHANNELS.conversationsRuns, { botId, conversationId }),
  startRun: (botId, input) => call(CHANNELS.runsStart, { botId, ...input }),
  getRun: (botId, runId) => call(CHANNELS.runsGet, { botId, runId }),
  attachRun: (botId, runId) => call(CHANNELS.runsAttach, { botId, runId }),
  reply: (botId, runId, input) => call(CHANNELS.runsReply, { botId, runId, ...input }),
  steer: (botId, runId, input) => call(CHANNELS.runsSteer, { botId, runId, ...input }),
  approve: (botId, runId, approvalId, input) => call(CHANNELS.runsApprove, { botId, runId, approvalId, ...input }),
  cancel: (botId, runId) => call(CHANNELS.runsCancel, { botId, runId }),
  runActivity: (botId, runId, after) => call(CHANNELS.runsActivity, { botId, runId, ...(after === undefined ? {} : { after }) }),
  runMetrics: (botId, ownerAccountId, runIds) => call(CHANNELS.runsMetrics, { botId, ownerAccountId, runIds }),
  agentExchanges: (agent, botId) => call(CHANNELS.agentExchanges, { ...agent, botId }),
  openExternal: (url) => call(CHANNELS.openExternal, { url }),
  retrySidecar: (botId) => call(CHANNELS.sidecarRetry, botId === undefined ? undefined : { botId }),
  restartSidecar: () => call(CHANNELS.sidecarRestart),
  peerConnections: () => call(CHANNELS.peersList),
  setServerPeerPair: input => call(CHANNELS.peersSetPair, input),
  setQcaPeerHost: input => call(CHANNELS.peersSetQcaHost, input),
  addServer: (input) => call(CHANNELS.serversAdd, input),
  setMainComputer: (botId) => call(CHANNELS.serversSetHome, { botId }),
  stopResidentEngine: (botId) => call(CHANNELS.serversStopResident, { botId }),
  setComputerAccess: (allowed) => call(CHANNELS.computersAccess, { allowed }),
  setDesktopTools: (on) => call(CHANNELS.desktopToolsSet, { on }),
  chooseComputer: (choice) => call(CHANNELS.computersChoose, { choice }),
  forgetComputer: (id) => call(CHANNELS.computersForget, { id }),
  accountSignIn: (input) => call(CHANNELS.accountSignIn, input),
  accountSignInWithCode: (code) => call(CHANNELS.accountCodeSignIn, { code }),
  newSignInCode: () => call(CHANNELS.accountCode),
  signInCodeState: () => call(CHANNELS.accountCodeState),
  accountSignOut: () => call(CHANNELS.accountSignOut),
  accountMergePlan: () => call(CHANNELS.accountMergePlan),
  mergeIntoAccount: () => call(CHANNELS.accountMerge),
  setAccountBackup: (on) => call(CHANNELS.accountBackup, { on }),
  backUpAccount: () => call(CHANNELS.accountBackupNow),
  bringBackFromAway: () => call(CHANNELS.accountBringBack),
  upgradeBackups: () => call(CHANNELS.backups),
  restoreUpgradeBackup: (id) => call(CHANNELS.backupsRestore, { id }),
  deleteUpgradeBackup: (id) => call(CHANNELS.backupsDelete, { id }),
  accountHost: () => call(CHANNELS.accountHost),
  openAccountHost: (origin) => call(CHANNELS.accountHostOpen, { origin }),
  closeAccountHost: () => call(CHANNELS.accountHostClose),
  setAccountHostPassword: () => call(CHANNELS.accountHostPassword),
  addBot: (input) => call(CHANNELS.botsAdd, input),
  qcaCatalog: (input) => call(CHANNELS.qcaCatalog, input),
  qcaCredential: (input) => call(CHANNELS.qcaCredential, input),
  setupQca: (input) => call(CHANNELS.qcaSetup, input),
  removeBot: (botId) => call(CHANNELS.botsRemove, { botId }),
  revokeCollabGrant: (botId) => call(CHANNELS.botsRevokeCollab, { botId }),
  testBot: (target) => call(CHANNELS.botsTest, target),
  getSettings: () => call(CHANNELS.settingsGet),
  checkForUpdates: () => call(CHANNELS.checkForUpdates),
  getUpdateStatus: () => call(CHANNELS.updatesStatus),
  checkReleaseUpdate: () => call(CHANNELS.updatesCheck),
  downloadReleaseUpdate: () => call(CHANNELS.updatesDownload),
  openReleasePage: () => call(CHANNELS.updatesOpenPage),
  onUpdateChanged(listener) {
    const wrapped = (_event: IpcRendererEvent, raw: unknown): void => {
      if (typeof raw === "object" && raw !== null && typeof (raw as { state?: unknown }).state === "string") {
        listener(raw as ReleaseUpdateView)
      }
    }
    ipcRenderer.on(EVENT_UPDATE_CHANGED, wrapped)
    return () => { ipcRenderer.removeListener(EVENT_UPDATE_CHANGED, wrapped) }
  },
  updateSettings: (patch) => call(CHANNELS.settingsUpdate, patch),
  quickLoad: () => call(CHANNELS.quickLoad),
  quickSave: (prefs) => call(CHANNELS.quickSave, prefs),
  quickClipboardChars: () => call(CHANNELS.quickClipboard),
  quickHide: () => call(CHANNELS.quickHide),
  quickResize: (height) => call(CHANNELS.quickResize, { height }),
  quickOpenInFlybots: (target) => call(CHANNELS.quickOpen, target),
  quickShowMain: () => call(CHANNELS.quickShowMain),
  exportAgent: (payload) => call(CHANNELS.bundlesExport, payload),
  publishA2a: (agent) => call(CHANNELS.a2aPublish, agent),
  detectCardClipboard: () => call(CHANNELS.cardsDetectClipboard),
  refreshA2aShare: (handle, revision) => call(CHANNELS.a2aShareRefresh, { handle, revision }),
  copyA2aShare: (handle) => call(CHANNELS.a2aShareCopy, { handle }),
  saveA2aShareFile: (handle) => call(CHANNELS.a2aShareSaveFile, { handle }),
  cancelA2aShare: (handle) => call(CHANNELS.a2aShareCancel, { handle }),
  importA2a: () => call(CHANNELS.a2aImport),
  previewA2aImport: (source) => call(CHANNELS.a2aImportPreview, source),
  confirmA2aImport: (input) => call(CHANNELS.a2aImportConfirm, input),
  cancelA2aImport: (handle) => call(CHANNELS.a2aImportCancel, { handle }),
  refreshA2aAgent: (botId, ref) => call(CHANNELS.a2aRefreshAgent, { botId, ref }),
  removeA2aAgent: (botId, ref) => call(CHANNELS.a2aRemoveAgent, { botId, ref }),
  listA2aInvites: (botId) => call(CHANNELS.a2aInvitesList, { botId }),
  updateA2aInvite: (botId, tokenId, patch) => call(CHANNELS.a2aInvitesUpdate, { botId, tokenId, ...patch }),
  revokeA2aInvite: (botId, tokenId) => call(CHANNELS.a2aInvitesRevoke, { botId, tokenId }),
  listA2aInbox: (botId, agent, options) => call(CHANNELS.a2aInboxList, { botId, agent, ...(options ?? {}) }),
  getA2aInboxExchange: (botId, agent, taskId) => call(CHANNELS.a2aInboxGet, { botId, agent, taskId }),
  getA2aInboundPolicy: (botId) => call(CHANNELS.a2aInboundPolicyGet, { botId }),
  setA2aInboundPolicy: (botId, patch) => call(CHANNELS.a2aInboundPolicySet, { botId, ...patch }),
  migrateLegacyA2a: (botId) => call(CHANNELS.a2aMigrateLegacy, { botId }),
  listA2aGrants: (botId, agent) => call(CHANNELS.a2aGrantsList, { botId, agent }),
  setA2aGrant: (botId, agent, caller, grant) => call(CHANNELS.a2aGrantsSet, { botId, agent, caller, grant }),
  importPreview: (botId) => call(CHANNELS.bundlesImportPreview, { botId }),
  importConfirm: (handle, confirm) => call(CHANNELS.bundlesImportConfirm, { handle, confirm }),
  importCancel: (handle) => call(CHANNELS.bundlesImportCancel, { handle }),
  changes: (botId, state) => call(CHANNELS.changesList, { botId, ...(state === undefined ? {} : { state }) }),
  change: (botId, changeId) => call(CHANNELS.changesGet, { botId, changeId }),
  decideChange: (botId, changeId, input) => call(CHANNELS.changesDecide, { botId, changeId, ...input }),
  undoChange: (botId, changeId) => call(CHANNELS.changesUndo, { botId, changeId }),
  listStandingApprovals: (botId) => call(CHANNELS.standingList, { botId }),
  revokeStandingApproval: (botId, approvalId) => call(CHANNELS.standingRevoke, { botId, approvalId }),
  setStandingApprovalTtl: (botId, approvalId, ttlSeconds) => call(CHANNELS.standingSetTtl, { botId, approvalId, ttlSeconds }),
  createAgent: (input) => call(CHANNELS.agentsCreate, input),
  deleteAgent: (botId, ref) => call(CHANNELS.agentsDelete, { botId, ref }),
  attachSkills: (botId, ref, skills) => call(CHANNELS.agentsAttachSkills, { botId, ref, skills }),
  setAgentIcon: (botId, ref, icon) => call(CHANNELS.agentsSetIcon, { botId, ref, icon }),
  setAgentModel: (botId, ref, model) => call(CHANNELS.agentsSetModel, { botId, ref, model }),
  setAgentEffort: (botId, ref, effort) => call(CHANNELS.agentsSetEffort, { botId, ref, effort }),
  marketplaceSearch: input => call(CHANNELS.marketplaceSearch, input),
  marketplaceApply: input => call(CHANNELS.marketplaceApply, input),
  librarySkills: (botId) => call(CHANNELS.skillsList, { botId }),
  inspectLibrarySkill: (botId, name) => call(CHANNELS.skillsInspect, { botId, name }),
  listAgentSkills: (botId, agent) => call(CHANNELS.skillsAgentList, { botId, agent }),
  installSkill: (input) => call(CHANNELS.skillsInstall, input),
  pickLocalSkillFolder: (botId, target, force) => call(CHANNELS.skillsPickLocal, { botId, target, ...(force === undefined ? {} : { force }) }),
  updateLibrarySkill: (botId, name) => call(CHANNELS.skillsUpdate, { botId, name }),
  removeLibrarySkill: (botId, name) => call(CHANNELS.skillsRemove, { botId, name }),
  detachAgentSkills: (botId, ref, skills) => call(CHANNELS.skillsDetach, { botId, ref, skills }),
  removeAgentSkill: (botId, ref, name) => call(CHANNELS.skillsRemoveFromAgent, { botId, ref, name }),
  listSkillSourceHosts: (botId) => call(CHANNELS.skillsSourceHosts, { botId }),
  setSkillSourceHosts: (botId, hosts) => call(CHANNELS.skillsSetSourceHosts, { botId, hosts }),
  listMcpServers: (botId) => call(CHANNELS.mcpList, { botId }),
  testMcpServer: (botId, serverId) => call(CHANNELS.mcpTest, { botId, serverId }),
  addMcpServer: (input) => call(CHANNELS.mcpAdd, input),
  updateMcpServer: (input) => call(CHANNELS.mcpUpdate, input),
  rotateMcpCredentials: (botId, serverId) => call(CHANNELS.mcpRotateCredentials, { botId, serverId }),
  removeMcpServer: (botId, serverId) => call(CHANNELS.mcpRemove, { botId, serverId }),
  setMcpAgentMounts: (botId, serverId, agentRefs) => call(CHANNELS.mcpSetMounts, { botId, serverId, agentRefs }),
  onboarding: () => call(CHANNELS.onboardingList),
  setOnboarding: (conversationId, on) => call(CHANNELS.onboardingSet, { conversationId, on }),
  modelSpec: (botId) => call(CHANNELS.modelsSpec, { botId }),
  discoverLocalModels: () => call(CHANNELS.modelsDiscover, undefined),
  discoverProviderModels: (baseUrl, apiFormat, apiKey) => call(CHANNELS.modelsDiscoverProvider, { baseUrl, ...(apiFormat === undefined ? {} : { apiFormat }), ...(apiKey === undefined || apiKey === "" ? {} : { apiKey }) }),
  useLocalModel: (choice) => call(CHANNELS.modelsUseLocal, choice),
  addModel: (botId, values) => call(CHANNELS.modelsAdd, { botId, values }),
  connectTOne: (botId) => call(CHANNELS.modelsConnectTOne, { botId }),
  listModels: (botId) => call(CHANNELS.modelsList, { botId }),
  setDefaultModel: (botId, modelId) => call(CHANNELS.modelsSetDefault, { botId, modelId }),
  listProviders: (botId) => call(CHANNELS.providersList, { botId }),
  discoverStoredProvider: (botId, providerId) => call(CHANNELS.providersDiscover, { botId, providerId }),
  updateProvider: (input) => call(CHANNELS.providersUpdate, input),
  rotateProviderKey: (botId, providerId, revision) => call(CHANNELS.providersRotateKey, { botId, providerId, ...(revision === undefined ? {} : { revision }) }),
  removeProvider: (botId, providerId, revision) => call(CHANNELS.providersRemove, { botId, providerId, ...(revision === undefined ? {} : { revision }) }),
  voiceSettings: () => call(CHANNELS.voiceList),
  saveVoiceProvider: (input) => call(CHANNELS.voiceSave, input),
  changeVoiceKey: (id) => call(CHANNELS.voiceKey, { id }),
  removeVoiceProvider: (id) => call(CHANNELS.voiceRemove, { id }),
  setDefaultVoice: (current) => call(CHANNELS.voiceDefault, current),
  refreshVoiceModels: (id) => call(CHANNELS.voiceRefreshModels, { id }),
  startVoice: (input) => call(CHANNELS.voiceStart, input),
  voiceAudio: (callId, pcm) => call(CHANNELS.voiceAudio, { callId, pcm }),
  voicePlayed: (callId, itemId, ms) => call(CHANNELS.voicePlayed, { callId, itemId, ms }),
  voiceAnswer: (callId, askId, text) => call(CHANNELS.voiceAnswer, { callId, askId, text }),
  stopVoice: (callId) => call(CHANNELS.voiceStop, { callId }),
  onVoice(listener) {
    const wrapped = (_event: IpcRendererEvent, event: VoiceEvent): void => listener(event)
    ipcRenderer.on(EVENT_VOICE, wrapped)
    return () => { ipcRenderer.removeListener(EVENT_VOICE, wrapped) }
  },
  onPmHub(listener) {
    const wrapped = (_event: IpcRendererEvent, snapshot: import("../shared/pm-hub-types.ts").PmHubSnapshot): void => listener(snapshot)
    ipcRenderer.on(EVENT_PM_HUB, wrapped)
    return () => { ipcRenderer.removeListener(EVENT_PM_HUB, wrapped) }
  },
  onPmHubChat(listener) {
    const wrapped = (_event: IpcRendererEvent, payload: { contactId: string; snapshot: import("../qca-ui/pm-chat-model.ts").PmChatSnapshot }): void => listener(payload)
    ipcRenderer.on(EVENT_PM_HUB_CHAT, wrapped)
    return () => { ipcRenderer.removeListener(EVENT_PM_HUB_CHAT, wrapped) }
  },
  listImagegenProviders: (botId) => call(CHANNELS.imagegenList, { botId }),
  addImagegenProvider: (input) => call(CHANNELS.imagegenAdd, input),
  updateImagegenProvider: (input) => call(CHANNELS.imagegenUpdate, input),
  rotateImagegenProviderKey: (botId, providerId, revision) => call(CHANNELS.imagegenRotateKey, { botId, providerId, ...(revision === undefined ? {} : { revision }) }),
  removeImagegenProvider: (botId, providerId, revision) => call(CHANNELS.imagegenRemove, { botId, providerId, ...(revision === undefined ? {} : { revision }) }),
  setDefaultImagegen: (botId, providerId, model) => call(CHANNELS.imagegenSetDefault, { botId, ...(providerId === undefined ? {} : { providerId }), ...(model === undefined ? {} : { model }) }),
  listSchedules: (botId, agentId) => call(CHANNELS.schedulesList, { botId, ...(agentId === undefined ? {} : { agentId }) }),
  dingTalkDuties: (request) => call(CHANNELS.dingTalkDuties, request),
  listDingTalkRobots: (botId) => call(CHANNELS.dingTalkRobots, { botId }),
  getDingTalkRobotChat: (botId, conversation) => call(CHANNELS.dingTalkRobotChat, { botId, conversation }),
  clearDingTalkRobotChat: (botId, conversation) => call(CHANNELS.dingTalkRobotChatClear, { botId, conversation }),
  listTwinDrafts: (botId, options) => call(CHANNELS.twinDraftsList, { botId, ...(options?.status === undefined ? {} : { status: options.status }) }),
  decideTwinDraft: (input) => call(CHANNELS.twinDraftsDecide, input),
  schedule: (request) => call(CHANNELS.schedule, request),
  listWatches: (botId, options) => call(CHANNELS.watchesList, { botId, ...(options?.agentId === undefined ? {} : { agentId: options.agentId }), ...(options?.status === undefined ? {} : { status: options.status }) }),
  checkWatch: (botId, watchId) => call(CHANNELS.watchesCheck, { botId, watchId }),
  cancelWatch: (botId, watchId) => call(CHANNELS.watchesCancel, { botId, watchId }),
  startMcpOAuth: (botId, serverId) => call(CHANNELS.mcpOAuthStart, { botId, serverId }),
  mcpOAuthStatus: (botId, serverId) => call(CHANNELS.mcpOAuthStatus, { botId, serverId }),
  openSecureInput: (botId, changeId) => call(CHANNELS.secureOpen, { botId, changeId }),
  secureRequest: () => call(CHANNELS.secureRequest),
  secureSubmit: (requestId, values) => call(CHANNELS.secureSubmit, { requestId, values }),
  secureCancel: (requestId) => call(CHANNELS.secureCancel, { requestId }),
  secureChooseFile: (requestId, field) => call(CHANNELS.secureChooseFile, { requestId, field }),
  secureClearFile: (requestId, field) => call(CHANNELS.secureClearFile, { requestId, field }),
  imeAsset: (name) => call(CHANNELS.imeAsset, { name }),

  listGroups: () => call(CHANNELS.groupsList),
  groupLinks: () => call(CHANNELS.groupsLinks),
  moveGroup: (groupId, to) => call(CHANNELS.groupsMove, { groupId, to }),
  takeOverGroup: (groupId, to) => call(CHANNELS.groupsTakeover, { groupId, to }),
  withdrawGroupPost: (botId, groupId, eventId) => call(CHANNELS.groupsWithdraw, { botId, groupId, eventId }),
  stopGroup: (botId, groupId) => call(CHANNELS.groupsStop, { botId, groupId }),
  friends: () => call(CHANNELS.friendsList),
  copyFriendAddress: (botId) => call(CHANNELS.friendsAddressCopy, { botId }),
  askFriend: (botId, input) => call(CHANNELS.friendsAsk, { botId, ...input }),
  acceptFriend: (botId, requestId) => call(CHANNELS.friendsAccept, { botId, requestId }),
  removeFriendRequest: (botId, requestId) => call(CHANNELS.friendsRemove, { botId, requestId }),
  blockFriend: (botId, username, on) => call(CHANNELS.friendsBlock, { botId, username, on }),
  listTeams: () => call(CHANNELS.teamsList),
  createTeam: (botId, input) => call(CHANNELS.teamsCreate, { botId, ...input }),
  leaveTeam: (botId, teamId) => call(CHANNELS.teamsLeave, { botId, teamId }),
  teamCode: (botId, teamId) => call(CHANNELS.teamsCode, { botId, teamId }),
  copyTeamCode: (botId, teamId, reset) => call(CHANNELS.teamsCodeCopy, { botId, teamId, reset }),
  revokeTeamCode: (botId, teamId) => call(CHANNELS.teamsCodeRevoke, { botId, teamId }),
  readTeamCode: () => call(CHANNELS.teamsRead),
  discardTeamCode: (handle) => call(CHANNELS.teamsDiscard, { handle }),
  joinTeam: (handle) => call(CHANNELS.teamsJoin, { handle }),
  signInForTeam: (handle, input) => call(CHANNELS.teamsSignIn, { handle, ...input }),
  disconnectTeamServer: () => call(CHANNELS.teamsDisconnect),
  removeTeamMember: (botId, teamId, accountId) => call(CHANNELS.teamsMemberRemove, { botId, teamId, accountId }),
  setTeamRole: (botId, teamId, accountId, role) => call(CHANNELS.teamsRole, { botId, teamId, accountId, role }),
  openTeamBot: (botId, teamId, agentId, dailyRuns) => call(CHANNELS.teamsBotOpen, { botId, teamId, agentId, ...(dailyRuns === undefined ? {} : { dailyRuns }) }),
  closeTeamBot: (botId, teamId, agent) => call(CHANNELS.teamsBotClose, { botId, teamId, agent }),
  askTeamBot: (botId, teamId, agent, input) => call(CHANNELS.teamsBotAsk, { botId, teamId, agent, ...input }),
  listContacts: () => call(CHANNELS.contactsList),
  syncContacts: () => call(CHANNELS.contactsSync),
  acceptContact: (contactId) => call(CHANNELS.contactsAccept, { contactId }),
  declineContact: (contactId) => call(CHANNELS.contactsDecline, { contactId }),
  removeContact: (contactId) => call(CHANNELS.contactsRemove, { contactId }),
  createContactCard: (input) => call(CHANNELS.contactsCardCreate, input),
  copyContactCard: (handle) => call(CHANNELS.contactsCardCopy, { handle }),
  discardContactCard: (handle) => call(CHANNELS.contactsCardDiscard, { handle }),
  contactCards: () => call(CHANNELS.contactsCards),
  revokeContactCard: (inviteId) => call(CHANNELS.contactsCardRevoke, { inviteId }),
  previewContactCard: (source) => call(CHANNELS.contactsPreview, { source }),
  requestContact: (input) => call(CHANNELS.contactsRequest, input),
  connectContact: (handle, allowPrivate) => call(CHANNELS.contactsConnect, { handle, allowPrivate }),
  openContactChat: (contactId) => call(CHANNELS.contactsOpenChat, { contactId }),
  contactGrants: (contactId) => call(CHANNELS.contactsGrantsGet, { contactId }),
  setContactGrants: (contactId, input) => call(CHANNELS.contactsGrantsSet, { contactId, ...input }),
  contactPeerAgents: (contactId) => call(CHANNELS.contactsPeerAgents, { contactId }),
  askContactPeerAgent: (contactId, agentId, input) => call(CHANNELS.contactsPeerAsk, { contactId, agentId, ...input }),
  inviteContactToGroup: (contactId, input) => call(CHANNELS.contactsGroupInvite, { contactId, ...input }),
  contactGroupInvites: () => call(CHANNELS.contactsGroupInvites),
  acceptContactGroupInvite: (inviteId, input) => call(CHANNELS.contactsGroupInviteAccept, { inviteId, ...input }),
  declineContactGroupInvite: (inviteId) => call(CHANNELS.contactsGroupInviteDecline, { inviteId }),
  inviteToGroup: (botId, groupId, input) => call(CHANNELS.groupsInvite, { botId, groupId, ...input }),
  copyGroupInvite: (handle) => call(CHANNELS.groupsInviteCopy, { handle }),
  discardGroupInvite: (handle) => call(CHANNELS.groupsInviteDiscard, { handle }),
  groupInvitations: (botId, groupId) => call(CHANNELS.groupsInvitations, { botId, groupId }),
  revokeGroupInvitation: (botId, groupId, invitationId) => call(CHANNELS.groupsInvitationRevoke, { botId, groupId, invitationId }),
  previewGroupInvitation: (input) => call(CHANNELS.groupsJoinPreview, input),
  acceptGroupInvitation: (input) => call(CHANNELS.groupsJoinAccept, input),
  declineGroupInvitation: (handle) => call(CHANNELS.groupsJoinDecline, { handle }),
  groupPeople: (botId, groupId) => call(CHANNELS.groupsPeople, { botId, groupId }),
  setGroupPersonRole: (botId, groupId, person, role) => call(CHANNELS.groupsPeopleRole, { botId, groupId, person, role }),
  removeGroupPerson: (botId, groupId, person) => call(CHANNELS.groupsPeopleRemove, { botId, groupId, person }),
  leaveGroup: (botId, groupId) => call(CHANNELS.groupsLeave, { botId, groupId }),
  addMyGroupAgents: (botId, groupId, agents) => call(CHANNELS.groupsMyAgentsAdd, { botId, groupId, agents }),
  removeMyGroupAgent: (botId, groupId, agent) => call(CHANNELS.groupsMyAgentsRemove, { botId, groupId, agent }),
  groupAgentControls: (botId, groupId, agent) => call(CHANNELS.groupsControlsGet, { botId, groupId, agent }),
  setGroupAgentControls: (botId, groupId, agent, controls) => call(CHANNELS.groupsControlsSet, { botId, groupId, agent, controls }),
  groupDrafts: (botId, groupId, agent) => call(CHANNELS.groupsDraftsList, { botId, groupId, agent }),
  heldGroupDrafts: () => call(CHANNELS.groupsDraftsHeld),
  decideGroupDraft: (botId, groupId, agent, grantSeq, decision) => call(CHANNELS.groupsDraftsDecide, { botId, groupId, agent, grantSeq, decision }),
  getGroup: (botId, groupId) => call(CHANNELS.groupsGet, { botId, groupId }),
  createGroup: (botId, input) => call(CHANNELS.groupsCreate, { botId, ...input }),
  updateGroup: (botId, groupId, patch) => call(CHANNELS.groupsUpdate, { botId, groupId, ...patch }),
  deleteGroup: (botId, groupId) => call(CHANNELS.groupsDelete, { botId, groupId }),
  addGroupAgents: (botId, groupId, agents) => call(CHANNELS.groupsMembersAdd, { botId, groupId, agents }),
  removeGroupAgent: (botId, groupId, agent) => call(CHANNELS.groupsMembersRemove, { botId, groupId, agent }),
  postGroupMessage: (botId, groupId, input) => call(CHANNELS.groupsPost, { botId, groupId, ...input }),
  groupHistory: (botId, groupId, page) => call(CHANNELS.groupsHistory, { botId, groupId, ...page }),
  readGroup: (botId, groupId, seq) => call(CHANNELS.groupsRead, { botId, groupId, seq }),
  openGroup: (botId, groupId, after) => call(CHANNELS.groupsOpen, { botId, groupId, ...(after === undefined ? {} : { after }) }),
  closeGroup: (botId, groupId) => call(CHANNELS.groupsClose, { botId, groupId }),
  qcaGroupTargets: () => call(CHANNELS.groupsQcaTargets),
  getGroupWaiting: (botId, groupId, wait) => call(CHANNELS.groupsWaitingGet, { botId, groupId, ...wait }),
  decideGroupWaiting: (botId, groupId, wait, input) => call(CHANNELS.groupsWaitingDecide, { botId, groupId, ...wait, ...input }),
  replyGroupWaiting: (botId, groupId, wait, input) => call(CHANNELS.groupsWaitingReply, { botId, groupId, ...wait, ...input }),
  decideGroupPin: (botId, groupId, pinId, decision) => call(CHANNELS.groupsPinsDecide, { botId, groupId, pinId, decision }),
  removeGroupPin: (botId, groupId, pinId) => call(CHANNELS.groupsPinsRemove, { botId, groupId, pinId }),
  getGroupMemory: (botId, groupId) => call(CHANNELS.groupsMemoryGet, { botId, groupId }),
  setGroupMemory: (botId, groupId, input) => call(CHANNELS.groupsMemorySet, { botId, groupId, ...input }),
  forgetGroupMemory: (botId, groupId, agent, alsoPromoted) => call(CHANNELS.groupsMemoryForget, { botId, groupId, agent, alsoPromoted }),
  getDreamReport: (botId, agent) => call(CHANNELS.dreamReportGet, { botId, agent }),
  decideDream: (botId, agent, input) => call(CHANNELS.dreamReportDecide, { botId, agent, ...input }),
  setMemoryShareable: (botId, agent, entryId, shareable) => call(CHANNELS.memoryShareableSet, { botId, agent, entryId, shareable }),
  listPersonalMemory: (botId, agent) => call(CHANNELS.personalMemoryList, { botId, agent }),
  rememberPersonalMemory: (botId, agent, input) => call(CHANNELS.personalMemoryRemember, { botId, agent, ...input }),
  editPersonalMemory: (botId, agent, input) => call(CHANNELS.personalMemoryEdit, { botId, agent, ...input }),
  confirmPersonalMemory: (botId, agent, input) => call(CHANNELS.personalMemoryConfirm, { botId, agent, ...input }),
  forgetPersonalMemory: (botId, agent, input) => call(CHANNELS.personalMemoryForget, { botId, agent, ...input }),
  dreamPersonalMemory: (botId, agent) => call(CHANNELS.personalMemoryDream, { botId, agent }),
  attachChoose: (scope) => call(CHANNELS.attachChoose, { scope }),
  attachPaste: (scope) => call(CHANNELS.attachPaste, { scope }),
  attachDrop(scope, files) {
    // The one place a path is learnt from the page's world: `getPathForFile` only answers for a real file the user dropped, and the path goes straight to the
    // main process. The page gets handles back; it cannot make this function name a path of its own.
    const paths: string[] = []
    for (const file of files) { try { const path = webUtils.getPathForFile(file as unknown as File); if (path !== "") paths.push(path) } catch { /* not a file of the system */ } }
    if (paths.length === 0) return Promise.resolve({ ok: false, error: { code: "invalid_request", message: "Flybots could not read those files from the drop. Use Attach… instead." } })
    return call(CHANNELS.attachDrop, { scope, paths })
  },
  attachRemove: (handle) => call(CHANNELS.attachRemove, { handle }),
  attachList: (scope) => call(CHANNELS.attachList, { scope }),
  attachPrivate: (handle, value) => call(CHANNELS.attachPrivate, { handle, private: value }),
  attachClear: (scope) => call(CHANNELS.attachClear, { scope }),
  saveAttachment: (handle) => call(CHANNELS.attachSave, { handle }),
  saveAttachments: (handles) => call(CHANNELS.attachSaveAll, { handles }),
  openAttachment: (handle) => call(CHANNELS.attachOpen, { handle }),
  removeAttachment: (handle) => call(CHANNELS.attachRemoveFile, { handle }),
  onAttachProgress(listener) {
    // Only a handle and two whole numbers pass.
    const wrapped = (_event: IpcRendererEvent, raw: unknown): void => {
      const r = raw as Partial<UploadProgressView> | null
      if (typeof r === "object" && r !== null && typeof r.handle === "string" && ATTACHMENT_HANDLE.test(r.handle) && Number.isSafeInteger(r.sent) && Number.isSafeInteger(r.total)) listener({ handle: r.handle, sent: r.sent as number, total: r.total as number })
    }
    ipcRenderer.on(EVENT_ATTACH_PROGRESS, wrapped)
    return () => { ipcRenderer.removeListener(EVENT_ATTACH_PROGRESS, wrapped) }
  },
  onGroupEvent(listener) {
    // Only the projected shape passes; anything else on the channel is dropped.
    const wrapped = (_event: IpcRendererEvent, raw: unknown): void => { const message = parseGroupStreamView(raw); if (message !== null) listener(message) }
    ipcRenderer.on(EVENT_GROUP, wrapped)
    return () => { ipcRenderer.removeListener(EVENT_GROUP, wrapped) }
  },
  qcaShell: {
    addConnection: (input) => call(CHANNELS.qcaShellAddConnection, input),
    workspaceConnections: (input) => call(CHANNELS.qcaShellWorkspaceConnections, input),
    openConnectionHelp: (input) => call(CHANNELS.qcaShellConnectionHelp, input),
    catalog: (input) => call(CHANNELS.qcaShellCatalog, input),
    agentSettings: (qcaBotId) => call(CHANNELS.qcaShellAgentSettings, { qcaBotId }),
    updateAgentSettings: (qcaBotId, change) => call(CHANNELS.qcaShellUpdateAgentSettings, { qcaBotId, change }),
    createEnvironment: (input) => call(CHANNELS.qcaShellCreateEnvironment, input),
    createBot: (input) => call(CHANNELS.qcaShellCreateBot, input),
    openCollaboration: (qcaBotId, phase) => call(CHANNELS.qcaShellOpenCollaboration, { qcaBotId, phase }),
    sessions: (qcaBotId) => call(CHANNELS.qcaShellSessions, { qcaBotId }),
    session: (sessionId) => call(CHANNELS.qcaShellSession, { sessionId }),
    history: (sessionId, after) => call(CHANNELS.qcaShellHistory, { sessionId, ...(after === undefined ? {} : { after }) }),
    botModels: (region) => call(CHANNELS.qcaShellSessionModels, { region }),
    sessionModels: (qcaBotId) => call(CHANNELS.qcaShellSessionModels, { qcaBotId }),
    createSession: (input) => call(CHANNELS.qcaShellCreateSession, input),
    send: (input) => call(CHANNELS.qcaShellSend, input),
    confirm: (input) => call(CHANNELS.qcaShellConfirm, input),
    cancel: (sessionId, submission) => call(CHANNELS.qcaShellCancel, { sessionId, submission }),
    attach: (sessionId, after) => call(CHANNELS.qcaShellAttach, { sessionId, ...(after === undefined ? {} : { after }) }),
    detach: (sessionId) => call(CHANNELS.qcaShellDetach, { sessionId }),
    credentialState: (region) => call(CHANNELS.qcaShellCredentialState, { region }),
    connect: (region) => call(CHANNELS.qcaShellConnect, { region }),
    disconnect: (region) => call(CHANNELS.qcaShellDisconnect, { region }),
    notificationState: () => call(CHANNELS.qcaShellNotificationState),
    registerNotifications: () => call(CHANNELS.qcaShellRegisterNotifications),
    unregisterNotifications: () => call(CHANNELS.qcaShellUnregisterNotifications),

  },
  a2aPickFiles: input => call(CHANNELS.a2aPickFiles, input),
  a2aShowFile: input => call(CHANNELS.a2aShowFile, input),
  a2aSaveFiles: input => call(CHANNELS.a2aSaveFiles, input),
  a2aShell: {
    bots: () => call(CHANNELS.a2aShellBots),
    ...(process.platform === "darwin" && {pmChat: input => call(CHANNELS.a2aShellPmChat,input)}),
    paste: () => call(CHANNELS.a2aShellPaste),
    remove: (botId) => call(CHANNELS.a2aShellRemove, { botId }),
    card: (botId) => call(CHANNELS.a2aShellCard, { botId }),
    run: (input) => call(CHANNELS.a2aShellRun, input),
    events: (input) => call(CHANNELS.a2aShellEvents, input),
    cancel: (botId, runId) => call(CHANNELS.a2aShellCancel, { botId, runId }),
    historyRead: () => call(CHANNELS.a2aShellHistoryRead),
    historyWrite: (botId, snapshot) => call(CHANNELS.a2aShellHistoryWrite, { botId, snapshot }),
  },
  onSecureRequested(listener) {
    const wrapped = (): void => listener()
    ipcRenderer.on(EVENT_SECURE_REQUESTED, wrapped)
    return () => { ipcRenderer.removeListener(EVENT_SECURE_REQUESTED, wrapped) }
  },
  onSecureEnded(listener) {
    const wrapped = (_event: IpcRendererEvent, ended: SecureEndedView): void => listener(ended)
    ipcRenderer.on(EVENT_SECURE_ENDED, wrapped)
    return () => { ipcRenderer.removeListener(EVENT_SECURE_ENDED, wrapped) }
  },
  onOpenConversation(listener) {
    const wrapped = (_event: IpcRendererEvent, target: OpenTarget): void => listener(target)
    ipcRenderer.on(EVENT_OPEN_CONVERSATION, wrapped)
    return () => { ipcRenderer.removeListener(EVENT_OPEN_CONVERSATION, wrapped) }
  },
  onQuickShown(listener) {
    const wrapped = (): void => listener()
    ipcRenderer.on(EVENT_QUICK_SHOWN, wrapped)
    return () => { ipcRenderer.removeListener(EVENT_QUICK_SHOWN, wrapped) }
  },
  onStatus(listener) {
    const wrapped = (_event: IpcRendererEvent, status: AppStatus): void => listener(status)
    ipcRenderer.on(EVENT_STATUS_CHANGED, wrapped)
    return () => { ipcRenderer.removeListener(EVENT_STATUS_CHANGED, wrapped) }
  },
  onAccountChanged(listener) {
    // Only the narrow shape passes; anything else on the channel is dropped.
    const wrapped = (_event: IpcRendererEvent, raw: unknown): void => { const hint = parseAccountHint(raw); if (hint !== null) listener(hint) }
    ipcRenderer.on(EVENT_ACCOUNT_CHANGED, wrapped)
    return () => { ipcRenderer.removeListener(EVENT_ACCOUNT_CHANGED, wrapped) }
  },
  onRun(runId, listener) {
    // The page chooses the run id, so it may only name a channel of the run-id shape, never an arbitrary one.
    if (!OPAQUE_ID.test(runId)) return () => undefined
    const channel = runChannel(runId)
    const wrapped = (_event: IpcRendererEvent, message: RunStreamMessage): void => listener(message)
    ipcRenderer.on(channel, wrapped)
    return () => { ipcRenderer.removeListener(channel, wrapped) }
  },
  onQcaSession(sessionId, listener) {
    // Same rule as runs: a session id may only name its own Forward-session channel.
    if (!QCA_SESSION_ID.test(sessionId)) return () => undefined
    const channel = qcaSessionChannel(sessionId)
    const wrapped = (_event: IpcRendererEvent, event: QcaEvent): void => listener(event)
    ipcRenderer.on(channel, wrapped)
    return () => { ipcRenderer.removeListener(channel, wrapped) }
  },
  onA2aRun(runId, listener) {
    // Same rule as runs: a run id may only name its own A2A run channel.
    if (!OPAQUE_ID.test(runId)) return () => undefined
    const channel = a2aRunChannel(runId)
    const wrapped = (_event: IpcRendererEvent, message: A2aRunStreamMessage): void => listener(message)
    ipcRenderer.on(channel, wrapped)
    return () => { ipcRenderer.removeListener(channel, wrapped) }
  },
}

contextBridge.exposeInMainWorld("flybots", api)
