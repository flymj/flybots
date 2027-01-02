import { useLinkedAgents } from "./hooks/use-linked-agents.ts"
import { LinkedConversation } from "./components/LinkedConversation.tsx"
import { PmHubConversation } from "./components/PmHubConversation.tsx"
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react"
import { PmPanel } from "../../vendor/pm-link/Panel.tsx"
import { PmHubAccountCard } from "./components/PmHubAccountCard.tsx"
import { flushSync } from "react-dom"
import { builtinAgentIcon } from "../shared/agent-icons.ts"
import { enginesKey, statusFor, type AgentView, type IpcError, type Result } from "../shared/model.ts"
import { engineKind, engineWords, setEngineKind } from "../shared/engine-words.ts"
import { Icon } from "../shared/Icon.tsx"
import { QuickSwitch } from "./components/QuickSwitch.tsx"
import { WorkspacePlaceholder } from "./components/WorkspacePlaceholder.tsx"
import { enginesOf, isSettingsView, navigationPages, settingsEngine, type Destination, type SettingsTab } from "./state/navigation.ts"
import { BotRail } from "./components/BotRail.tsx"
import { A2aShareDialog, type A2aShareMetadata } from "./components/A2aShareDialog.tsx"
import { AddModelDialogView } from "./components/AddModelDialog.tsx"
import { AddVoiceDialog } from "./components/AddVoiceDialog.tsx"
import { VoiceBar } from "./components/VoiceBar.tsx"
import { useVoiceCall } from "./hooks/use-voice-call.ts"
import type { VoiceSettingsView } from "../shared/voice.ts"
import { AddImagegenDialog } from "./components/AddImagegenDialog.tsx"
import { dingTalkDutyRequest, type DutySearch } from "./state/dingtalk-duty-request.ts"
import { qoderSetupRequest } from "./state/qoder-setup.ts"
import { QcaSetupForm } from "./components/QcaSetup.tsx"
import { BundleDialogs, Modal } from "./components/BundleDialogs.tsx"
import { Chat, type PeerLookup } from "./components/Chat.tsx"
import { isQoderApiHost } from "../shared/agent-url.ts"
import { ApprovalDock } from "./components/ApprovalDock.tsx"
import { A2aApprovalBanner, upsertA2aApproval, type A2aApprovalItem } from "./components/A2aApprovalBanner.tsx"
import { hiddenCopies, newsWithoutCopies, withoutCopies } from "../shared/account-away.ts"
import { AccountAwayBanner } from "./components/AccountAway.tsx"
import { UpdateBanner } from "./components/UpdateBanner.tsx"
import { WatchDock } from "./components/WatchDock.tsx"
import { Watches, emptyWatchScope } from "./state/watches.ts"
import { DreamCard } from "./components/DreamCard.tsx"
import { useDream } from "./hooks/use-dream.ts"
import { useA2aInbox } from "./hooks/use-a2a-inbox.ts"
import { usePersonalMemory } from "./hooks/use-personal-memory.ts"
import { ChangesView } from "./components/ChangesView.tsx"
import { VoxAgentSettings } from "./components/VoxAgentSettings.tsx"
import { AgentSettingsDialog } from "./components/AgentSettingsDialog.tsx"
import { PZoneSettings } from "./components/PZoneSettings.tsx"
import { ConversationHeader, ConversationSidebar, type HeaderEffortProps } from "./components/ConversationHeader.tsx"
import { ComposerDrafts } from "./state/composer-drafts.ts"
import { Composer, type ComposerHandle } from "./components/Composer.tsx"
import { ConversationList } from "./components/ConversationList.tsx"
import { DingTalkChatList, DingTalkChatPanel, robotChatsOf } from "./components/DingTalkChats.tsx"
import { useDingTalkRobots } from "./hooks/use-dingtalk-robots.ts"
import { GroupRail } from "./components/GroupRail.tsx"
import { GroupView } from "./components/GroupView.tsx"
import { JoinGroupDialog } from "./components/JoinGroupDialog.tsx"
import { InviteDialog } from "./components/InviteDialog.tsx"
import { NewGroupDialogView } from "./components/NewGroupDialog.tsx"
import { useFriends } from "./hooks/use-friends.ts"
import { ImportAgentDialog } from "./components/ImportAgentDialog.tsx"
import { PasteCardDialog } from "./components/PasteCardDialog.tsx"
import { NewAgentDialogView } from "./components/NewAgentDialog.tsx"
import { ModelsPage } from "./components/ModelsPage.tsx"
import { ExtensionsPage } from "./components/ExtensionsPage.tsx"
import { ContactsPanel, ContactThreads } from "./components/ContactsPanel.tsx"
import { PeopleTabs, TeamsPanel } from "./components/TeamsPanel.tsx"
import { ComputersPage } from "./components/ComputersPanel.tsx"
import { NetworkPage } from "./components/NetworkPage.tsx"
import { SetupHintBar, SetupStart } from "./components/SetupPanel.tsx"
import { SettingsMenu } from "./components/SettingsMenu.tsx"
import { SettingsPage } from "./components/SettingsPage.tsx"
import { StatusLine } from "./components/StatusLine.tsx"
import { BuiltinIme } from "./components/BuiltinIme.tsx"
import { WelcomeCard } from "./components/Welcome.tsx"
import { useAddModel } from "./hooks/use-add-model.ts"
import { useAgentModel } from "./hooks/use-agent-model.ts"
import { useAgentEffort } from "./hooks/use-agent-effort.ts"
import { useBundles } from "./hooks/use-bundles.ts"
import { useChanges } from "./hooks/use-changes.ts"
import { useMcpOAuth } from "./hooks/use-mcp-oauth.ts"
import { useGroups } from "./hooks/use-groups.ts"
import { useHeldDrafts } from "./hooks/use-held-drafts.ts"
import { useUnreadReport } from "./hooks/use-unread-report.ts"
import { unreadTotal } from "./state/unread-total.ts"
import { MODEL_PENDING_CODE, MODEL_PENDING_TEXT } from "./state/models-loading.ts"
import { useQcaGroupTargets } from "./hooks/use-qca-group-targets.ts"
import { useNewAgent } from "./hooks/use-new-agent.ts"
import { useNow } from "./hooks/use-now.ts"
import { isTwinDraftPending, useTwinDrafts } from "./hooks/use-twin-drafts.ts"
import { useStaging } from "./hooks/use-staging.ts"
import { useDropZone } from "./hooks/use-drop-zone.ts"
import { NO_RUN_IMAGES, type StagedView } from "../shared/attachments.ts"
import { useRunActivity } from "./hooks/use-run-activity.ts"
import { useAgentExchanges } from "./hooks/use-agent-exchanges.ts"
import { agentPollMs, readsForHint } from "./state/account-refresh.ts"
import { useConversationHistory } from "./hooks/use-conversation-history.ts"
import { useConversationMetrics } from "./hooks/use-conversation-metrics.ts"
import { useRunFollower } from "./hooks/use-run-follower.ts"
import { useTurnActions } from "./hooks/use-turn-actions.ts"
import { agentHosts } from "./state/new-agent.ts"
import { AgentLists } from "./state/agent-lists.ts"
import { ExitFullscreen } from "./components/DesktopWindow.tsx"
import { appReducer, navigates, type AppAction, conversationRows, initialState, listsConversations, selectedAgent, selectedBot, selectedGroup, selectedGroupBot, selectedGroupDetail, selectedTimeline, showsGroup, threadAdvanced, viewingAgentThread, viewingEarlier, viewingTopic, type View } from "./state/app-state.ts"
import { agentChoices, createPayload, defaultGroupHost, machinesFrom, newGroupDialog, startFromAgent, withHost, newGroupReducer, remoteAgentChoices, type AgentChoice, type NewGroupAction, type NewGroupDialog } from "./state/new-group.ts"
import { useGroupLinks } from "./hooks/use-group-links.ts"
import { groupKey } from "./state/groups.ts"
import { agentThreadId, createTopicThreadId } from "../shared/agent-thread.ts"
import { activeTurn, chatGate, chatReducer, emptyChat, MAX_QUEUE_ATTEMPTS, nextQueued, retryDelay, visibleTurns, type ChatAction, type QueuedMessage, type QueueHold } from "./state/chat.ts"
import { resolveRejectedSteer } from "./state/run-input.ts"
import { changeToOpen, entryFor, pendingCount, type ChangesAction } from "./state/changes.ts"
import { canStartSetup, newAgentListChanges, setupHint } from "./state/onboarding.ts"
import { showWelcome, welcome } from "./state/welcome.ts"
import { computerChoice } from "./state/computer-choice.ts"
import { modelOptions, modelValue, showsModel } from "./state/agent-model.ts"
import { effectiveReasoning, effortNote, effortOptions, effortOptionsWithoutLevels, effortValue, showsEffortControl } from "./state/agent-effort.ts"
import { ONBOARDING_ASK_AGAIN_INPUT, ONBOARDING_FIRST_INPUT } from "../shared/onboarding.ts"
import { LIMITS, type AccountHint } from "../shared/ipc.ts"
import type { PmHubSnapshot } from "../shared/pm-hub-types.ts"
import { hubRailContacts as hubContactsOf } from "./state/hub-contacts.ts"
import type { BotView, OpenTarget, ModelAddedView, NewAgentRef, ReleaseUpdateView, ScheduleView, SecureEndedView } from "../shared/model.ts"

/** After a change of the model catalog, when the lists are read again (VoxLoom settles within seconds; a busy executor swaps later). */
const MODEL_SETTLE_MS = [800, 2_000, 5_000, 12_000] as const
/** After a run ends, when the Agent list is read a second time. */
const AGENTS_REREAD_MS = 2_000

async function unwrap<T>(result: Promise<Result<T>>): Promise<{ ok: true; value: T } | { ok: false; error: IpcError }> { return await result }

/** What became of a message: with the Agent, kept in the queue until it can go, or not taken (the reason is a notice). */
type Delivery = boolean | "held"
const draftKey = (id: string | null, ref: string | undefined, thread: string | null) => JSON.stringify([id, ref, thread])

export function App() {
  const [contactThreads] = useState(() => new ContactThreads())
  const [teamThreads] = useState(() => new ContactThreads())
  const pmLink = window.flybots.pmLink
  const pmHub = window.flybots.pmHub
  const [pmHubState, setPmHubState] = useState<PmHubSnapshot | null>(null)
  const [startInLinks] = useState(() => !!(pmLink || pmHub) && window.location.hash === "#agent-links")
  const [peopleTab, setPeopleTab] = useState<"contacts" | "teams" | "links">(startInLinks ? "links" : "contacts")
  const [networkSettings, setNetworkSettings] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general")
  const [sharing, setSharing] = useState<{ message: string; error: boolean } | null>(null)
  const [a2aShare, setA2aShare] = useState<A2aShareMetadata | null>(null)
  const [a2aShareTarget, setA2aShareTarget] = useState<AgentView | null>(null)
  const [pasteCardOpen, setPasteCardOpen] = useState(false)
  const [invitesRefreshKey, setInvitesRefreshKey] = useState(0)
  const [importTarget, setImportTarget] = useState<{ host: BotView; navigation: number } | null>(null)
  const [addImagegenOpen, setAddImagegenOpen] = useState(false)
  const [addVoiceOpen, setAddVoiceOpen] = useState(false)
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettingsView | null>(null)
  const readVoiceSettings = useCallback(() => { void window.flybots.voiceSettings().then((r) => { if (r.ok) setVoiceSettings(r.value) }) }, [])
  useEffect(() => {
    readVoiceSettings()
    // A key that was just typed makes its provider usable.
    return window.flybots.onSecureEnded((ended) => { if (ended.status === "applied") readVoiceSettings() })
  }, [readVoiceSettings])
  const [qoderRequest, setQoderRequest] = useState<ReturnType<typeof qoderSetupRequest>>(null)
  const [qoderError, setQoderError] = useState<string | null>(null)
  const [a2aApprovals, setA2aApprovals] = useState<A2aApprovalItem[]>([])
  const [releaseUpdate, setReleaseUpdate] = useState<ReleaseUpdateView | null>(null)
  const updateAvailable = releaseUpdate?.state === "available" || (releaseUpdate?.state === "downloaded" && releaseUpdate.canInstallInPlace)
  const [dismissedUpdateKey, setDismissedUpdateKey] = useState<string | null>(null)
  useEffect(() => {
    void unwrap(window.flybots.getUpdateStatus()).then((r) => { if (r.ok) setReleaseUpdate(r.value) })
    return window.flybots.onUpdateChanged((next) => setReleaseUpdate(next))
  }, [])
  const [qoderBusy, setQoderBusy] = useState(false)
  const [remoteBusy, setRemoteBusy] = useState(false)
  const [remoteError, setRemoteError] = useState<string | null>(null)
  const [deleteDialog, setDeleteDialog] = useState<{ bot: BotView; agent?: AgentView | undefined; busy: boolean; error: string | null } | null>(null)
  // On compact windows the inspector floats above the chat so the default
  // 1100px desktop window gives the conversation room to breathe. Keep the
  // user's wide-window preference independent of the temporary overlay.
  const [compact, setCompact] = useState(() => window.innerWidth < 1220)
  const [wideDetails, setWideDetails] = useState(true)
  const [overlay, setOverlay] = useState(false)
  const layoutRef = useRef<HTMLDivElement>(null)
  const restoreDetailsFocus = useRef(false)
  const sidebarOpen = compact ? overlay : wideDetails
  const setSidebarOpen = compact ? setOverlay : setWideDetails
  const closeDetails = useCallback(() => {
    restoreDetailsFocus.current = true
    setSidebarOpen(false)
  }, [setSidebarOpen])
  useEffect(() => {
    const resize = () => setCompact(window.innerWidth < 1220)
    window.addEventListener("resize", resize)
    return () => window.removeEventListener("resize", resize)
  }, [])
  const [dutyRequest, setDutyRequest] = useState<(DutySearch & { key: string; nonce: number }) | null>(null)
  const [dutyRefreshKey, setDutyRefreshKey] = useState(0)
  const clearDutyRequest = useCallback((nonce: number) => setDutyRequest(current => current?.nonce === nonce ? null : current), [])
  const sharingInProgress = useRef(false)
  const [linkedId, setLinkedId] = useState<string | null>(null)
  const [state, rawDispatch] = useReducer(appReducer, startInLinks ? { ...initialState, view: "contacts" as const } : initialState)
  const selectedLink = state.view === "linked" ? linkedId : null
  const links = useLinkedAgents(selectedLink, state.view === "contacts" && peopleTab === "links")
  useEffect(() => {
    if (!pmHub) return
    let alive = true
    const loadPmHub = () => {
      void pmHub({ op: "status" }).then((r) => {
        if (alive && r.ok) setPmHubState(r.value)
      })
    }
    loadPmHub()
    const off = window.flybots.onPmHub?.(() => {
      loadPmHub()
      void links.call({ op: "status" }).catch(() => {})
    })
    return () => {
      alive = false
      off?.()
    }
  }, [pmHub, links.call])
  const hubRailContacts = useMemo(() => hubContactsOf(pmHubState), [pmHubState])
  const pmHubPeerCount = hubRailContacts.length
  const navigation = useRef(0)
  const dispatch = useCallback((action: AppAction) => {
    if (navigates(action)) navigation.current += 1
    rawDispatch(action)
  }, [])
  const latest = useRef(state)
  latest.current = state
  const dispatchConversationChat = useCallback((conversationId: string, action: ChatAction) => dispatch({ type: "chat", conversationId, action }), [])
  const hasHistoryTurns = useCallback((id: string) => (latest.current.chats[id]?.turns.length ?? 0) > 0, [])
  const readHistory = useConversationHistory(dispatchConversationChat, hasHistoryTurns)
  const bot = selectedBot(state)
  const botId = state.selectedBotId
  // The account's Agents without their copies here, unless those are what there is now.
  const shownGroups = useMemo(() => withoutCopies(state.railGroups, hiddenCopies(state.status), state.selectedAgentRef), [state.railGroups, state.status, state.selectedAgentRef])
  const news = useMemo(() => newsWithoutCopies(state.unreadByBot, state.status), [state.unreadByBot, state.status])
  // What every part below reads is the selected bot's engine: the one on this machine, or the server the bot runs on.
  const status = statusFor(state.status, botId)
  // The models and tools pages are about an engine, not about the open conversation, which may be with an outside Agent.
  const [pickedEngine, setPickedEngine] = useState<string | null>(null)
  const engineBot = settingsEngine(state.bots, bot, pickedEngine)
  const engineRef = useRef<string | null>(null)
  engineRef.current = engineBot?.id ?? null
  // Update and sign-in hints are worded for the engine behind the selected bot (shared/engine-words.ts).
  setEngineKind(engineKind(status?.sidecar))
  const sidecarReady = (status?.sidecar.state === "running" || status?.sidecar.state === "attached") && status.login !== "not_logged_in"
  // The local VoxLoom needs its sidecar; an A2A bot is reachable on its own.
  const ready = bot === null ? sidecarReady : bot.kind === "voxloom" ? sidecarReady : true
  const hasList = listsConversations(bot)
  const now = useNow()
  const twinDrafts = useTwinDrafts({ botId, enabled: ready && bot?.kind === "voxloom" && bot.capabilities?.twinDrafts === true })
  const pendingTwinDrafts = twinDrafts.drafts.filter((draft) => isTwinDraftPending(draft, now))
  // ---- group chat: the lists, the selected group's live subscription, the calls of its view and dialogs
  const heldDrafts = useHeldDrafts(state.groups.list.rows.map((row) => `${row.groupId}:${row.headSeq}`).join(","), state.bots.some((bot) => bot.capabilities?.groupInvitations === true))
  const readingGroup = !state.settingsOpen && showsGroup(state)
  const visibleGroupId = readingGroup ? state.groups.selected : null
  const groups = useGroups({ state, status: state.status, dispatch, watching: readingGroup })
  useUnreadReport(unreadTotal({ unreadByBot: news, groups: state.groups.list.rows, selectedGroupId: visibleGroupId, held: heldDrafts, pendingTwinDrafts: pendingTwinDrafts.length }))
  const [newGroup, setNewGroup] = useState<NewGroupDialog | null>(null)
  const [inviteGroup, setInviteGroup] = useState<{ botId: string; groupId: string } | null>(null)
  const [joining, setJoining] = useState(false)
  const people = useFriends()
  const accountBotId = state.status?.account?.botId
  const qcaTargets = useQcaGroupTargets(newGroup !== null)
  // The machines a group can live on (and how each is linked), and YOUR Agents on every one of them: the New group dialog picks across machines.
  const groupLinks = useGroupLinks(newGroup !== null)
  const hostMachines = machinesFrom(state.bots, groupLinks)
  const newGroupChoices = (dialog: NewGroupDialog): AgentChoice[] => {
    return [
      ...agentChoices(shownGroups[dialog.botId]?.agents ?? [], state.bots, dialog.botId, qcaTargets ?? [], hostMachines),
      ...remoteAgentChoices((id) => shownGroups[id]?.agents, hostMachines, dialog.botId, state.bots),
    ]
  }
  /** Opens New group on `host` (this computer by default); every connected machine's Agents are read so they can be picked. `picked`: Agent keys chosen beforehand. */
  const openNewGroup = (host: BotView | undefined, picked: readonly string[] = [], start: Partial<NewGroupDialog> = {}) => {
    if (host === undefined) return
    setNewGroup({ ...newGroupDialog(host.id, picked), ...start })
    for (const candidate of state.bots) if (candidate.kind === "voxloom" && candidate.capabilities?.groups === true) void readAgents(candidate.id)
  }
  const dispatchNewGroup = useCallback((action: NewGroupAction) => setNewGroup((current) => (current === null ? current : newGroupReducer(current, action))), [])

  // ---- status: initial value, then pushes from the main process
  const [choosingComputer, setChoosingComputer] = useState(false)
  const [statusError, setStatusError] = useState<string | null>(null)
  const statusRevision = useRef(0)
  const refreshStatus = useCallback(async () => {
    const revision = ++statusRevision.current
    const result = await window.flybots.status().catch(() => null)
    // A newer status push takes precedence over a slower initial read.
    if (revision !== statusRevision.current) return
    if (result?.ok) dispatch({ type: "status", status: result.value })
    else setStatusError(result?.error.message ?? "Could not check the engine. Try again or reopen Flybots.")
  }, [dispatch])
  useEffect(() => {
    const off = window.flybots.onStatus((next) => {
      ++statusRevision.current
      dispatch({ type: "status", status: next })
    })
    void refreshStatus()
    return () => { ++statusRevision.current; off() }
  }, [dispatch, refreshStatus])

  // ---- setup mode: the conversations the main process holds as in setup (it attaches the interview note to their runs)
  const refreshOnboarding = useCallback(async () => { const r = await unwrap(window.flybots.onboarding()); if (r.ok) dispatch({ type: "onboarding", conversations: r.value.conversations }) }, [])
  useEffect(() => { void refreshOnboarding() }, [refreshOnboarding])

  // ---- the quick-ask window can ask for a conversation to be shown
  //      It may be the Agent's conversation this window already shows: read it again so what quick ask added is here too.
  useEffect(() => window.flybots.onOpenConversation((target) => {
    dispatch({ type: "open_target", target, now: Date.now() })
    void readHistory(target.botId, target.conversationId, true)
  }), [readHistory])

  // ---- bots (the list also carries each bot's capabilities, which is what the UI offers)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [workspaceError, setWorkspaceError] = useState<string | null>(null)
  const botReads = useRef({ next: 0, accepted: 0 })
  const readBots = useCallback(async (id?: string) => {
    const reads = botReads.current
    const request = ++reads.next
    const r = await unwrap(window.flybots.bots(id)).catch((): Result<BotView[]> => ({
      ok: false, error: { code: "unavailable", message: "Could not load the workspace. Try again or reopen Flybots." },
    }))
    if (request === reads.next) setCatalogError(!r.ok ? r.error.message : !r.value.length ? "No connections were found. Check your engine settings and try again." : null)
    if (r.ok && request > reads.accepted) {
      reads.accepted = request
      dispatch({ type: "bots", bots: r.value })
    }
    return r
  }, [dispatch])
  const refreshBots = useCallback(async () => { await readBots(botId ?? "voxloom") }, [botId, readBots])
  const rememberImportedBot = (bot: BotView, intent: number): void => {
    // Older catalogs were requested before this receipt and may omit the Bot.
    botReads.current.accepted = ++botReads.current.next
    dispatch({ type: "bot_imported", bot, navigation: intent })
  }
  const engines = enginesKey(state.status)
  useEffect(() => { void refreshBots() }, [refreshBots, engines])

  // ---- Agents and conversations of the selected bot, once it is reachable
  const conversationReads = useRef(new Set<string>())
  const readConversations = useCallback(async (id: string) => {
    if (conversationReads.current.has(id)) return
    conversationReads.current.add(id)
    try {
      const r = await unwrap(window.flybots.conversations(id))
      if (!r.ok) return
      const current = latest.current
      const snap = current.threadActivityByBot[id]
      if (snap !== undefined) {
        const agents = current.railGroups[id]?.agents ?? []
        for (const conv of r.value) {
          if (conv.id !== agentThreadId(conv.agent, id)) continue
          const match = agents.find((a) => a.ownerAccountId === conv.agent.ownerAccountId && a.agentId === conv.agent.agentId)
          if (match === undefined || !threadAdvanced(snap[match.ref], conv)) continue
          if (viewingAgentThread(current, id, match) && activeTurn(current.chats[conv.id] ?? emptyChat) === null) {
            void readHistory(id, conv.id)
          } else {
            loaded.current.delete(conv.id)
          }
        }
      }
      dispatch({ type: "conversations", botId: id, conversations: r.value })
    } finally {
      conversationReads.current.delete(id)
    }
  }, [readHistory])
  const refreshConversations = useCallback(async () => {
    if (botId !== null && hasList) await readConversations(botId)
  }, [botId, hasList, readConversations])
  const [agentLists] = useState(() => new AgentLists(
    id => window.flybots.agents(id),
    (id, result) => dispatch({ type: "agents_read", botId: id, result }),
  ))
  const readAgents = agentLists.read
  const readAgentGroup = useCallback(async (id: string, reportFailure?: boolean) => { await readAgents(id, reportFailure) }, [readAgents])
  const refreshAgents = useCallback(async () => {
    if (botId !== null) await readAgents(botId, false, true)
  }, [botId, readAgents])
  const agentModelRef = useRef<{ reload(): Promise<unknown> } | null>(null)
  const refreshAgentsRef = useRef(refreshAgents)
  const sharedAccount = (state.status?.computers?.computers.length ?? 0) > 0 && botId === (state.status?.homeBotId ?? "voxloom")
  refreshAgentsRef.current = refreshAgents
  useEffect(() => {
    if (!ready || botId === null) return
    void readAgents(botId, true)
    void refreshConversations()
    if (bot?.kind !== "voxloom") return
    const refresh = () => {
      if (document.hidden) return
      void readAgents(botId)
      if (hasList) void refreshConversations()
    }
    const timer = setInterval(refresh, agentPollMs(bot?.capabilities, sharedAccount))
    window.addEventListener("focus", refresh)
    return () => { clearInterval(timer); window.removeEventListener("focus", refresh) }
  }, [ready, botId, bot?.kind, bot?.capabilities?.accountEvents, sharedAccount, hasList, refreshAgents, readAgents, refreshConversations, status?.sidecar.state, engines])

  const navigationIntent = useCallback(() => navigation.current, [])
  const openDiscoveredAgent = async (botId: string, ref: string, intent: number): Promise<void> => {
    const result = await readAgents(botId, true, true)
    if (!result.ok) return
    if (!result.value.some(agent => agent.ref === ref)) {
      dispatch({ type: "agents_read", botId, result: { ok: false, error: { code: "not_found", message: "The Agent was added but is not listed yet. Refresh Agents to find it." } } })
      return
    }
    dispatch({ type: "open_discovered_agent", botId, ref, navigation: intent, now: Date.now() })
  }

  // ---- Agent bundles: refresh the origin and open the new Agent if navigation still belongs to this import.
  const bundles = useBundles({
    onImported: (result, importedBotId, intent) => { void openDiscoveredAgent(importedBotId, result.agent.ref, intent) },
  })

  const openCreatedAgent = (created: NewAgentRef, createdBotId: string, intent = navigation.current): void => {
    void (async () => {
      const id = agentThreadId(created, createdBotId)
      loaded.current.add(id) // a new Agent's conversation has no history to load
      const marked = await unwrap(window.flybots.setOnboarding(id, true))
      if (marked.ok) dispatch({ type: "onboarding", conversations: marked.value.conversations })
      await openDiscoveredAgent(createdBotId, created.ref, intent)
    })()
  }
  const newAgent = useNewAgent({ dataDir: status?.dataDir ?? null, navigation: navigationIntent, onCreated: (created, id, _attached, intent) => openCreatedAgent(created, id, intent) })
  const agent = selectedAgent(state)
  const [settingsTarget, setSettingsTarget] = useState<string | null>(null)
  const ownedSettingsTarget = bot?.kind === "voxloom" && agent !== null && agent.owned && agent.kind !== "a2a"
    ? JSON.stringify([botId, agent.ref]) : null
  useEffect(() => { setSettingsTarget(null) }, [ownedSettingsTarget, state.view])
  // "New group…" in the Agent's own header: a group on top of this chat, with this Agent already picked.
  const headerNewGroupStart = startFromAgent(state.bots, bot, agent)
  const headerNewGroup = headerNewGroupStart === null || agent === null ? undefined : {
    agentName: agent.name,
    disabled: headerNewGroupStart.availability.kind === "disabled" ? headerNewGroupStart.availability.reason : null,
    onOpen: () => openNewGroup(headerNewGroupStart.host ?? undefined, [agent.ref]),
  }
  // ---- the Agent's model in the conversation header: the owner's own VoxLoom Agents, on a server that lists models
  useEffect(() => {
    setRemoteBusy(false)
    setRemoteError(null)
  }, [botId, agent?.ref])
  const agentEffort = useAgentEffort({ botId, enabled: bot?.kind === "voxloom" && bot.capabilities?.models === true, agentRef: agent?.ref ?? null, onChanged: refreshAgents, onRefused: () => agentModelRef.current?.reload() ?? Promise.resolve() })
  const agentModel = useAgentModel({ botId, enabled: bot?.kind === "voxloom" && bot.capabilities?.models === true, agentRef: agent?.ref ?? null, onChanged: refreshAgents, afterPick: async ({ ref, model, choices }) => {
    // An effort the new model does not offer goes back to the model default (the effort itself cannot have changed during the pick).
    if (agent === null || agent.thinkingEffort === undefined) return
    await agentEffort.clearIfUnsupported(ref, agent.thinkingEffort, model, choices)
  } })
  agentModelRef.current = agentModel
  const headerEffort: HeaderEffortProps | undefined = (() => {
    if (!showsEffortControl(bot, agent, agentModel.choices)) return undefined
    const reasoning = effectiveReasoning(agentModel.choices ?? [], agent.model)
    const note = effortNote(reasoning)
    return {
      options: reasoning === undefined ? effortOptionsWithoutLevels(agent.thinkingEffort) : effortOptions(reasoning, agent.thinkingEffort),
      value: effortValue(agent.thinkingEffort), busy: agentEffort.busy || agentModel.busy, error: agentEffort.error, ...(note === undefined ? {} : { note }),
      onPick: (value) => { void agentEffort.pick(agent.ref, value) },
    }
  })()
  const headerModel = showsModel(bot, agent) && agentModel.choices !== null ? {
    options: modelOptions(agentModel.choices, agent.model), value: modelValue(agent.model),
    busy: agentModel.busy || agentEffort.busy, error: agentModel.error, onPick: (value: string) => { void agentModel.pick(agent.ref, value) },
  } : undefined
  // The Agents of the main computer can work on the person's other computers: which one is this chat on?
  const computers = bot?.kind === "voxloom" && agent !== null && agent.kind !== "a2a" && botId === (status?.homeBotId ?? "voxloom") ? computerChoice(status?.computers, bot.name) : null
  const headerComputer = computers === null ? undefined : { choice: computers, busy: choosingComputer, onPick: (choice: string) => {
    setChoosingComputer(true)
    void unwrap(window.flybots.chooseComputer(choice)).then(async () => { await refreshStatus(); setChoosingComputer(false) })
  } }
  const settingsModelNote = headerModel === undefined
    ? agentModel.loading ? "Loading the engine’s model catalog…" : "Model changes are unavailable. Check 设置 → 引擎与备份 and 设置 → 模型."
    : headerEffort === undefined ? "This engine did not report the Agent’s thinking effort. Check 设置 → 引擎与备份."
    : undefined
  const conversationId = state.selectedConversation
  // ---- what the selected Agent would like to remember from its groups (the Dream report), docked above its composer
  const dream = useDream({ botId, agent: agent !== null && agent.owned ? { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId } : null, enabled: bot?.kind === "voxloom" && bot.capabilities?.groupMemory === true && state.groups.selected === null, conversationId })
  const personalMemoryEnabled = bot?.kind === "voxloom" && agent !== null && agent.owned && agent.kind !== "a2a" && bot.capabilities?.personalMemory === true && state.groups.selected === null
  const personalMemory = usePersonalMemory({
    botId,
    agent: agent !== null && agent.owned ? { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId } : null,
    enabled: personalMemoryEnabled,
  })
  const a2aInboxEnabled = bot?.kind === "voxloom" && agent !== null && agent.owned && agent.kind !== "a2a" && bot.capabilities?.a2aInbox === true && state.groups.selected === null
  const a2aInbox = useA2aInbox({
    botId,
    agent: agent !== null && agent.owned ? { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId } : null,
    enabled: a2aInboxEnabled,
  })
  const chat = conversationId === null ? emptyChat : state.chats[conversationId] ?? emptyChat
  const telemetry = useConversationMetrics({
    enabled: sidebarOpen && state.view === "chat" && state.groups.selected === null && bot?.kind === "voxloom" && agent !== null && agent.owned && agent.kind !== "a2a",
    botId,
    ownerAccountId: agent?.ownerAccountId ?? null,
    conversationId,
    chat,
    choices: agentModel.choices,
    agentModel: agent?.model,
  })
  const [scheduleList, setScheduleList] = useState<{ key: string; rows: ScheduleView[]; error: string | null; canManage: boolean } | null>(null)
  const latestScheduleRefresh = useRef(0)
  const composerRef = useRef<ComposerHandle>(null)
  // The composer is remounted per conversation, so its draft lives here: switching to another Agent and back keeps what was typed,
  // and no conversation ever sees another's draft.
  const composerKey = draftKey(botId, agent?.ref, conversationId)
  const [drafts] = useState(() => new ComposerDrafts())
  const [groupAttachments, setGroupAttachments] = useState(false)
  useSyncExternalStore(drafts.subscribe, drafts.revision, drafts.revision)
  const agentDraft = (id: string, entry: AgentView) => drafts.hasText(draftKey(id, entry.ref, agentThreadId(entry, id)))
  const groupDraft = (groupId: string) => drafts.hasText(`group:${groupId}`)
  const schedulesSupported = bot?.kind === "voxloom" && bot.capabilities?.schedules === true
  const scheduleKey = botId === null || agent === null ? null : JSON.stringify([botId, agent.agentId])
  const activeSchedules = scheduleList?.key === scheduleKey ? scheduleList : null
  const refreshSchedules = useCallback(async () => {
    const request = ++latestScheduleRefresh.current
    if (botId === null || scheduleKey === null || !ready || agent === null || !agent.owned || agent.kind === "a2a" || !schedulesSupported) return
    const r = await unwrap(window.flybots.listSchedules(botId, agent.agentId))
    if (request !== latestScheduleRefresh.current) return
    if (!r.ok) {
      setScheduleList((previous) => ({ key: scheduleKey, rows: previous?.key === scheduleKey ? previous.rows : [], canManage: previous?.key === scheduleKey && previous.canManage, error: r.error.message }))
      return
    }
    setScheduleList(r.value.status === "unsupported"
      ? { key: scheduleKey, rows: [], canManage: false, error: r.value.reason }
      : { key: scheduleKey, rows: r.value.schedules, canManage: r.value.canManage === true, error: null })
  }, [botId, ready, agent?.agentId, agent?.owned, agent?.kind, scheduleKey, schedulesSupported])
  useEffect(() => { void refreshSchedules() }, [refreshSchedules])

  // ---- generic background async Watches for the selected Agent (docked above ApprovalDock & Composer)
  const [watches] = useState(() => new Watches(window.flybots))
  const watchAgentId = ready && agent?.owned && agent.kind !== "a2a"
    && bot?.kind === "voxloom" && bot.capabilities?.watches === true ? agent.agentId : null
  const readWatchScope = useCallback(() => botId === null || watchAgentId === null
    ? emptyWatchScope : watches.view(botId, watchAgentId), [watches, botId, watchAgentId])
  const watchScope = useSyncExternalStore(watches.subscribe, readWatchScope)
  const refreshWatches = useCallback(async () => {
    if (botId !== null && watchAgentId !== null) await watches.refresh(botId, watchAgentId)
  }, [watches, botId, watchAgentId])
  useEffect(() => { void refreshWatches() }, [refreshWatches])
  const refreshWatchesRef = useRef(refreshWatches)
  refreshWatchesRef.current = refreshWatches

  const allExchanges = useAgentExchanges(state, dispatch)
  const threadId = agent === null || botId === null ? null : agentThreadId(agent, botId)
  const exchanges = useMemo(() => allExchanges.filter(exchange => (exchange.conversationId ?? threadId) === conversationId), [allExchanges, threadId, conversationId])
  const reloadRobotChat = useCallback((id: string) => { if (botId !== null) void readHistory(botId, id) }, [botId, readHistory])
  const dingTalk = useDingTalkRobots({ botId, enabled: bot?.capabilities?.dingTalkRobots === true && agent?.owned === true, conversation: conversationId, onActivity: reloadRobotChat })
  const rows = useMemo(() => {
    const listed = new Set(robotChatsOf(dingTalk.robots, agent?.agentId ?? null).map(({ chat }) => chat.conversation))
    return conversationRows(state, Date.now()).filter((row) => !listed.has(row.id))
  }, [state, dingTalk.robots, agent?.agentId])

  // ---- history of the selected conversation, loaded once per conversation (chats started here are already current)
  const loaded = useRef(new Set<string>())
  const showingConversation = state.view === "chat" && state.groups.selected === null
  const loadHistory = useCallback(async (id: string) => {
    if (botId === null) return
    await readHistory(botId, id)
  }, [botId, readHistory])
  useEffect(() => {
    if (!showingConversation || conversationId === null || loaded.current.has(conversationId) || !ready) return
    // A chat started here is current; one opened from quick ask exists on the peer, so its history is worth asking for.
    if (state.drafts.some((draft) => draft.id === conversationId && draft.remote !== true)) { loaded.current.add(conversationId); return }
    loaded.current.add(conversationId)
    void loadHistory(conversationId)
  }, [conversationId, ready, showingConversation, state.drafts, loadHistory])
  // The Agent's conversation is shared with quick ask: coming back to this window or regaining network reads it again (live turns here are kept).
  useEffect(() => {
    if (conversationId === null || !ready) return
    const onWake = (): void => { if (loaded.current.has(conversationId)) void loadHistory(conversationId) }
    window.addEventListener("focus", onWake)
    window.addEventListener("online", onWake)
    return () => {
      window.removeEventListener("focus", onWake)
      window.removeEventListener("online", onWake)
    }
  }, [conversationId, ready, loadHistory])

  // ---- configuration Changes (revision 4): the inbox and the cards' calls; an A2A bot and an old server have none
  const changesSupported = bot?.kind === "voxloom" && bot.capabilities?.changes === true
  const dispatchChange = useCallback((action: ChangesAction) => dispatch({ type: "change", action }), [])
  const canEnterSecrets = changesSupported && bot?.capabilities?.changeFields === true
  const changes = useChanges({
    botId, supported: changesSupported, secure: canEnterSecrets, dispatch: dispatchChange,
    // "Create on <machine>": the Agent was made on another machine; the rail selects it there and its setup conversation opens, as after New Agent.
    navigation: navigationIntent,
    onPlaced: (placed, intent) => openCreatedAgent(placed.agent, placed.botId, intent),
    // An approved instructions Change ends setup mode in the main process; learn it.
    onDecided: (change) => { if (change.affects === "instructions") void refreshOnboarding() },
  })
  const mcpOAuthSupported = bot?.kind === "voxloom" && bot.capabilities?.mcpOAuth === true
  const mcpOAuth = useMcpOAuth({
    botId,
    enabled: mcpOAuthSupported,
    onCompleted: () => { void refreshAgents(); void changes.refresh() },
  })
  // The tools page may be about another engine than the selected one: its sign-ins are followed there.
  const engineIsSelected = engineBot === null || engineBot.id === botId
  const engineOAuthSupported = engineBot?.capabilities?.mcpOAuth === true
  const otherOAuth = useMcpOAuth({
    botId: engineBot?.id ?? null,
    enabled: !engineIsSelected && engineOAuthSupported && state.view === "extensions",
    onCompleted: () => { setExtensionsRefreshKey((k) => k + 1) },
  })
  const engineOAuth = engineIsSelected ? mcpOAuth : otherOAuth
  // A connection the user asked for just now goes straight to the window that takes its values.
  const inputOpened = useRef(new Set<string>())
  useEffect(() => {
    const open = changes.actions.openSecure
    if (open === undefined || !document.hasFocus()) return
    const change = changeToOpen(chat.turns, inputOpened.current, Date.now())
    if (change === null) return
    inputOpened.current.add(change.changeId)
    open(entryFor(state.changes, change))
  }, [chat.turns, state.changes, changes.actions.openSecure])
  const oauthServerIds = useMemo(() => {
    const ids = new Set<string>()
    for (const entry of Object.values(state.changes.entries)) {
      if (entry.change.oauthServerId !== undefined && entry.change.state === "applied" && entry.change.undoneAt === null) {
        ids.add(entry.change.oauthServerId)
      }
    }
    for (const turn of chat.turns) {
      for (const chg of turn.run?.changes ?? []) {
        if (chg.oauthServerId !== undefined && chg.state === "applied" && chg.undoneAt === null) {
          ids.add(chg.oauthServerId)
        }
      }
    }
    for (const [id, entry] of Object.entries(mcpOAuth.entries)) {
      if (entry.status !== null && entry.status.status !== "none") ids.add(id)
    }
    return [...ids]
  }, [state.changes.entries, chat.turns, mcpOAuth.entries])
  const oauthServerKey = oauthServerIds.join("\0")
  useEffect(() => {
    if (mcpOAuthSupported && oauthServerIds.length > 0) mcpOAuth.checkKnown(oauthServerIds)
  }, [mcpOAuthSupported, oauthServerKey, mcpOAuth.checkKnown])
  const changeActions = mcpOAuthSupported
    ? {
        ...changes.actions,
        oauth: {
          byServer: mcpOAuth.entries,
          onAuthorize: (serverId: string) => { void mcpOAuth.authorize(serverId) },
          onCheckStatus: (serverId: string) => { void mcpOAuth.refreshStatus(serverId) },
        },
      }
    : changes.actions

  const [modelsRefreshKey, setModelsRefreshKey] = useState(0)
  const [extensionsRefreshKey, setExtensionsRefreshKey] = useState(0)
  // VoxLoom applies a provider or default change to its catalog a moment after it answers (it reconciles, and may swap its executor), so one read
  // right away can still show the old list: the lists are read now and again a few times while it settles. A newer change replaces the schedule.
  const modelSettle = useRef<Array<ReturnType<typeof setTimeout>>>([])
  const settleModels = useCallback(() => {
    for (const timer of modelSettle.current) clearTimeout(timer)
    const read = (): void => { setModelsRefreshKey((k) => k + 1); void agentModelRef.current?.reload(); void refreshAgentsRef.current() }
    read()
    // An engine that announces model changes (`models.changed`) is read again on that event; the timed settle is for engines that cannot say.
    const announces = (id: string | null): boolean => id === null || latest.current.bots.find((b) => b.id === id)?.capabilities?.accountEvents === true
    modelSettle.current = announces(latest.current.selectedBotId) && announces(engineRef.current) ? [] : MODEL_SETTLE_MS.map((ms) => setTimeout(read, ms))
  }, [])
  useEffect(() => () => { for (const timer of modelSettle.current) clearTimeout(timer) }, [])
  const reloadAfterModel = () => {
    void refreshStatus()
    void refreshBots()
    settleModels()
  }
  // ---- Add a model (design D4): from the status line and from the New Agent dialog's no-model failure. The key is typed in the secure-input window.
  const addModel = useAddModel({
    onAdded: (model: ModelAddedView | null, origin) => {
      reloadAfterModel()
      // The New Agent dialog that sent the user here can try again.
      if (origin === "new_agent") newAgent.modelAdded(`A model was added. ${model?.message ?? ""} Press Create again.`.replace(/\s+/gu, " ").trim())
    },
  })
  const openAddModel = canEnterSecrets && botId !== null ? (origin: "status" | "new_agent"): void => { void addModel.open(botId, origin) } : undefined

  // ---- the secure-input window ended for a Change: learn what became of it, whoever asked
  const reloadAfterModelRef = useRef(reloadAfterModel)
  reloadAfterModelRef.current = reloadAfterModel
  const onSecureEnded = useCallback((ended: SecureEndedView) => {
    if (ended.botId === "flybots-qca") return
    if (ended.botId === "flybots-account") { void refreshStatus(); void refreshBots(); return }
    const handled = addModel.secureEnded(ended)
    if (!handled && ended.status === "applied") {
      if (ended.model !== undefined) reloadAfterModelRef.current()
      else if (ended.botId === botId) {
        void refreshAgents()
        setExtensionsRefreshKey(k => k + 1)
      }
    }
    void (async () => {
      const r = await unwrap(window.flybots.change(ended.botId, ended.changeId))
      if (r.ok) dispatch({ type: "change", action: { type: "seen", changes: [r.value] } })
      void changes.refresh()
    })()
  }, [addModel, changes, botId, refreshAgents])
  const secureEndedRef = useRef(onSecureEnded)
  secureEndedRef.current = onSecureEnded
  useEffect(() => window.flybots.onSecureEnded((ended) => secureEndedRef.current(ended)), [])

  // ---- the engine says what changed in the account (capability `accountEvents`): read that list once. The polls above stay as a slow safety net.
  const onAccountHint = (hint: AccountHint): void => {
    const reads = readsForHint(hint, latest.current.selectedBotId)
    if (reads.models) {
      void refreshStatus()
      void refreshBots()
      setModelsRefreshKey((k) => k + 1)
      void agentModelRef.current?.reload()
    } else if (hint.botId === engineRef.current && readsForHint(hint, hint.botId).models) {
      setModelsRefreshKey((k) => k + 1)
    }
    if (reads.agents) {
      void readAgents(hint.botId, false, true)
      if (latest.current.bots.some((candidate) => candidate.kind === "acp")) void readBots()
    }
    if (reads.changes) void changes.refresh()
    if (reads.watches) {
      void refreshWatchesRef.current()
      void refreshConversations()
      const currentConv = latest.current.selectedConversation
      if (currentConv !== null) void loadHistory(currentConv)
    }
    if (hint.kind === "wake") onWakeHint(hint)
    if (hint.kind === "a2a_approval") setA2aApprovals((items) => upsertA2aApproval(items, hint))
    twinDrafts.onHint(hint)
    groups.onHint(hint)
    dream.onHint(hint)
  }
  // The engine woke the Agent with finished background work: a turn exists in that conversation now. Open here: read it, and the run follower
  // attaches to it (`attachRun`) like to any unfinished run found in history, so it streams live. Not open: forget what was read of it (the next
  // opening reads again), refresh the lists and mark the Agent unread.
  const onWakeHint = (hint: Extract<AccountHint, { kind: "wake" }>): void => {
    const s = latest.current
    const open = s.view === "chat" && s.groups.selected === null && s.selectedBotId === hint.botId && s.selectedConversation === hint.conversationId
    if (open) { void readHistory(hint.botId, hint.conversationId); return }
    loaded.current.delete(hint.conversationId)
    dispatch({ type: "wake_unread", botId: hint.botId, agent: hint.agent })
    void readConversations(hint.botId)
  }
  const accountHintRef = useRef(onAccountHint)
  accountHintRef.current = onAccountHint
  useEffect(() => window.flybots.onAccountChanged((hint) => accountHintRef.current(hint)), [])

  // ---- Agents created or deleted by conversation (a card, the inbox or a run's own report): the rail asks for its list again
  //      A Change of the model catalog (a provider added, removed or edited by conversation, a new default) makes the model lists read again too.
  const accounted = useRef(new Set<string>())
  useEffect(() => {
    const fresh = newAgentListChanges(state.changes.entries, accounted.current)
    if (fresh.length === 0 || botId === null) return
    for (const id of fresh) accounted.current.add(id)
    void refreshAgents()
    setExtensionsRefreshKey(k => k + 1)
    if (fresh.some((key) => state.changes.entries[key.split(":undo:")[0]!]?.change.affects === "models")) reloadAfterModelRef.current()
  }, [state.changes.entries, botId, refreshAgents])

  // ---- live runs
  useRunFollower({
    chats: state.chats,
    botIdFor: (id) => state.botOf[id] ?? botId,
    dispatchChat: dispatchConversationChat,
    onEnd: (id, run) => {
      const target = latest.current.botOf[id] ?? botId
      // What a run changed about its Agent (a new name, a skill) may be written as the run closes, and a rename the Agent makes itself leaves
      // no Change to learn it from: read the list now and once more shortly after.
      if (target !== null) { void readAgents(target, false, true); setTimeout(() => { void readAgents(target, false, true) }, AGENTS_REREAD_MS) }
      if (id === latest.current.selectedConversation) setDutyRefreshKey(key => key + 1)
      void refreshConversations(); void refreshSchedules(); void refreshWatchesRef.current(); if (run !== null && run.changes.length > 0) void changes.refresh()
    },
    // A managing run reports what its model proposed on the run view: look when a batch of tools finished, not on a timer.
    onEvent: (id, runId, logged) => {
      const event = logged.event as { kind: string; code?: unknown }
      if (event.kind !== "stage" || event.code !== "tool_batch_done") return
      const turn = latest.current.chats[id]?.turns.find((candidate) => candidate.runId === runId)
      const target = latest.current.botOf[id]
      if (turn === undefined || target === undefined) return
      void window.flybots.getRun(target, runId).then((r) => {
        if (!r.ok) return
        dispatch({ type: "chat", conversationId: id, action: { type: "run", run: r.value } })
      })
      // The tools that just ran may have renamed or reconfigured the Agent without a Change (its own direct write): the list is cheap to read again.
      void readAgents(target, false, true)
    },
  })

  // ---- what the runs did (thinking, tools, calls to other Agents), for a bot that reports it
  const reportsSteps = (id: string): boolean => latest.current.bots.find((candidate) => candidate.id === id)?.capabilities?.activity === true
  useRunActivity({
    chats: state.chats,
    botIdFor: (id) => state.botOf[id] ?? botId,
    supports: reportsSteps,
    dispatchChat: dispatchConversationChat,
  })

  // ---- actions
  const counter = useRef(0)

  const chatDispatch = useCallback((action: ChatAction) => { if (conversationId !== null) dispatch({ type: "chat", conversationId, action }) }, [conversationId])
  const { actions, busyKeys, cancel } = useTurnActions({
    botId, conversationId, dispatchChat: chatDispatch,
    navigation: navigationIntent,
    onPlaced: (placed, intent) => openCreatedAgent(placed.agent, placed.botId, intent),
    reload: () => { if (conversationId !== null) void loadHistory(conversationId) },
  })

  /** Where each conversation's held messages go: its queue keeps moving while the person looks at another Agent. */
  const queueTargets = useRef(new Map<string, OpenTarget>())
  /** `onBusy` takes a message the engine refused because it still answers an earlier one. */
  const startMessage = async (text: string, target: OpenTarget, staged: readonly StagedView[] = [], onBusy?: () => Delivery): Promise<Delivery> => {
    const { botId, conversationId, agent } = target
    const key = `local:${counter.current += 1}`
    const imageItems = staged.filter((item) => item.kind === "image")
    const fileItems = staged.filter((item) => item.kind === "file")
    dispatch({
      type: "chat",
      conversationId,
      action: {
        type: "sending",
        key,
        input: text,
        ...(imageItems.length === 0 ? {} : { images: imageItems.map((image) => ({ name: image.name, ...(image.previewHandle === undefined ? {} : { previewHandle: image.previewHandle }) })) }),
        ...(fileItems.length === 0 ? {} : { files: fileItems.map((file) => ({ name: file.name, mediaType: file.typeWords, sizeBytes: file.size })) }),
      },
    })
    const r = await unwrap(window.flybots.startRun(botId, { agent: { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }, input: text, conversation: conversationId, ...(staged.length === 0 ? {} : { images: staged.map((item) => item.handle) }) }))
    if (!r.ok) {
      dispatch({ type: "chat", conversationId, action: { type: "send_failed", key, error: r.error } })
      if (r.error.code === "conversation_busy" && activeTurn(latest.current.chats[conversationId] ?? emptyChat) === null) {
        void readHistory(botId, conversationId)
      }
      return r.error.code === "conversation_busy" && onBusy !== undefined ? onBusy() : false
    }
    dispatch({ type: "chat", conversationId, action: { type: "started", key, run: r.value } })
    if (botId === state.selectedBotId) void refreshConversations()
    return true
  }

  const openQoder = async (connected: BotView) => {
    const intent = state.navigation
    rememberImportedBot(connected, intent)
    const agents = await readAgents(connected.id, true, true)
    setQoderRequest(null)
    const peer = agents.ok && agents.value.find(row => row.callable)
    if (!peer) {
      setQoderError(agents.ok ? "The Qoder bot was added but has no callable agent. Check its runtime identity before testing." : "The Qoder bot was added. Verification could not start: " + agents.error.message)
      return
    }
    const target = { botId: connected.id, conversationId: agentThreadId(peer, connected.id), agent: { ownerAccountId: peer.ownerAccountId, agentId: peer.agentId } }
    dispatch({ type: "open_discovered_agent", botId: connected.id, ref: peer.ref, navigation: intent, now: Date.now() })
    await startMessage("连接验证，请只回复 QCA_READY。", target)
  }

  const send = async (text: string, images: readonly StagedView[] = []): Promise<boolean> => {
    if (agent === null || conversationId === null || botId === null) return false
    const active = activeTurn(latest.current.chats[conversationId] ?? emptyChat)
    const dutyCommand = /^\/(?:值守|duty)(?=\s|$)/iu.test(text.trimStart())
    const duty = images.length === 0 && (active === null || dutyCommand) ? dingTalkDutyRequest(text) : null
    if (duty !== null && bot?.kind === "voxloom" && agent.owned && agent.kind === "local") {
      setDutyRequest({ key: JSON.stringify([botId, agent.ownerAccountId, agent.agentId]), ...duty, nonce: ++counter.current })
      setSidebarOpen(true)
      return true
    }
    // An explicit local command (including an invalid one) is never sent to the model or to another backend.
    if (dutyCommand) {
      chatDispatch({ type: "notice", error: { code: "duty_picker_unavailable", message: images.length
        ? "群值守命令不接受附件。移除附件后再试。"
        : duty === null ? "请输入 /值守 和单行群名，每个群名最多 512 个字符。"
        : "请在自己拥有的 VoxLoom Agent 对话中使用群值守命令。" } })
      return false
    }
    if (active === null) {
      const request = bot?.kind === "voxloom" && botId === "voxloom" && agent.kind !== "a2a" && images.length === 0 ? qoderSetupRequest(text) : null
      if (request !== null) { setQoderError(null); setQoderRequest(request); return true }
    } else if (images.length > 0) {
      chatDispatch({ type: "notice", error: { code: "run_busy", message: "Pictures can only go with a new message. Wait for the Agent to finish, or take the pictures off this one." } })
      return false
    }
    if (active?.status === "waiting_input") return actions.reply(active, text)
    return await deliver(text, { botId, conversationId, agent }, images) !== false
  }

  /** Gives a message to the Agent: into the run that is working, else as a new run. One that cannot go yet is held in the queue, never handed back. */
  const deliver = async (text: string, target: OpenTarget, images: readonly StagedView[] = [], queued: QueuedMessage | null = null): Promise<Delivery> => {
    const { botId, conversationId, agent } = target
    const chatDispatch = (action: ChatAction) => dispatch({ type: "chat", conversationId, action })
    const current = latest.current.chats[conversationId] ?? emptyChat
    const active = activeTurn(current)
    const hold = (reason?: QueueHold): Delivery => {
      const id = queued?.id ?? crypto.randomUUID()
      const attempts = (queued?.attempts ?? 0) + 1
      const until = reason === "retry" && attempts >= MAX_QUEUE_ATTEMPTS ? "end" : reason
      if (until === "busy" && attempts >= MAX_QUEUE_ATTEMPTS) return false
      queueTargets.current.set(conversationId, target)
      chatDispatch({ type: "queued", id, input: text, at: queued?.at ?? Date.now(), ...(until === undefined ? {} : { hold: until }) })
      if (until === "retry" || until === "busy") setTimeout(() => chatDispatch({ type: "queue_due", id }), retryDelay(attempts))
      return "held"
    }
    const begin = () => startMessage(text, target, images, images.length > 0 ? undefined : () => hold("busy"))
    // What was typed first goes first.
    if (queued === null && images.length === 0 && current.queued?.[0] !== undefined && current.queued[0].status !== "failed") return hold()
    if (active === null) return begin()
    if (active.status !== "running" || active.runId === null) return hold()
    const inputId = crypto.randomUUID()
    const { runId } = active
    const result = await window.flybots.steer(botId, runId, { inputId, message: text })
    if (result.ok && typeof result.value === "object") {
      chatDispatch({ type: "continued", previous: result.value.previous, run: result.value.run, input: text })
      void refreshConversations()
      return true
    }
    // Not taken now: queue it at once so the person can go on typing. The queue looks into why, and offers it again.
    if (queued === null && result.ok && (result.value === "deferred" || result.value === "unsupported")) return hold("retry")
    if (!result.ok || result.value !== "accepted") {
      const outcome = await resolveRejectedSteer(
        result,
        () => window.flybots.getRun(botId, runId),
        () => unwrap(window.flybots.startRun(botId, { agent: { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }, input: text, conversation: conversationId })),
      )
      if (outcome.kind === "reconciled") {
        const current = latest.current.chats[conversationId] ?? emptyChat
        const reconciled = { type: "reconciled", run: outcome.run } as const
        chatDispatch(reconciled)
        if (activeTurn(chatReducer(current, reconciled)) === null) return begin()
        return hold("retry")
      }
      if (outcome.kind === "superseded_started") {
        // The replacement run actually started: step the old turn aside and attach the newly started turn.
        const key = `local:${counter.current += 1}`
        chatDispatch({ type: "superseded", runId })
        dispatch({ type: "chat", conversationId, action: { type: "sending", key, input: text } })
        dispatch({ type: "chat", conversationId, action: { type: "started", key, run: outcome.run } })
        if (botId === state.selectedBotId) void refreshConversations()
        return true
      }
      if (outcome.kind === "still_busy") {
        // The engine still holds this conversation busy on the active turn: keep it active so Stop stays usable, and send the message when it can go.
        return hold(outcome.reason === "unsupported" ? "end" : "retry")
      }
      if (outcome.kind === "start_failed") {
        chatDispatch({ type: "notice", error: outcome.error })
        return false
      }
      const message = !result.ok ? "Could not confirm delivery to this run. Check the conversation before sending again."
        : "This run is closing or not ready for input. Your draft is still here."
      chatDispatch({ type: "notice", error: { code: "steer_not_accepted", message } })
      return false
    }
    chatDispatch({ type: "steered", runId: active.runId, id: inputId, input: text, at: Date.now() })
    return true
  }

  // Each queue owns its handoff, also while another conversation is open. A delayed failure can neither overwrite a
  // newer draft nor put a private message into another Agent's composer.
  const flushing = useRef(new Set<string>())
  useEffect(() => {
    for (const [id, waiting] of Object.entries(state.chats)) {
      const target = queueTargets.current.get(id)
      const kind = state.bots.find((candidate) => candidate.id === target?.botId)?.kind
      if (target === undefined || kind === undefined || (kind === "voxloom" && !sidecarReady) || flushing.current.has(id)) continue
      const queued = nextQueued(waiting)
      if (queued === null) continue
      const queueDispatch = (action: ChatAction) => dispatch({ type: "chat", conversationId: id, action })
      flushing.current.add(id)
      queueDispatch({ type: "queue_status", id: queued.id, status: "sending" })
      void (async () => {
        let delivery: Delivery = false
        try { delivery = await deliver(queued.input, target, [], queued) }
        catch { queueDispatch({ type: "notice", error: { code: "queued_not_sent", message: "Could not confirm delivery. Check the conversation before sending again." } }) }
        finally {
          flushing.current.delete(id)
          // A held message is back in its place in the queue already.
          if (delivery !== "held") queueDispatch(delivery ? { type: "dequeued", id: queued.id } : { type: "queue_status", id: queued.id, status: "failed" })
        }
      })()
    }
  }, [state.chats, state.bots, sidecarReady, deliver])

  // Another Agent that answers in its own voice in this chat: its icon and Qoder origin, from the Agent lists the app already holds (else the app's default look for it).
  const peerLook: PeerLookup = (target) => {
    const found = [...state.agents, ...Object.values(state.railGroups).flatMap((group) => group.agents)].find((item) => item.ownerAccountId === target.ownerAccountId && item.agentId === target.agentId)
    return found === undefined ? null : { icon: builtinAgentIcon(found.icon, found.ref), qoder: isQoderApiHost(found.a2aSummary?.host) }
  }
  // An earlier conversation is read-only: the Agent is talked to in its long-term conversation or a user-started topic.
  const earlier = viewingEarlier(state)
  const inTopic = viewingTopic(state)
  const canStartNewTopic = bot?.kind === "voxloom" && agent !== null && agent.kind !== "a2a" && conversationId !== null && !earlier
  const newTopicBusy = activeTurn(chat) !== null
  const newTopicEmpty = inTopic && visibleTurns(chat).length === 0
  const liveGate = chatGate(chat)
  const voice = useVoiceCall({
    key: agent === null || conversationId === null || botId === null || earlier || state.groups.selected !== null ? null : `${botId}|${conversationId}`,
    agentName: agent?.name ?? "Agent",
    chat: () => latest.current.chats[conversationId ?? ""] ?? emptyChat,
    send: (text) => send(text),
  }, voiceSettings)
  const closeAddVoice = useCallback(() => { setAddVoiceOpen(false); readVoiceSettings() }, [readVoiceSettings])
  const gate = earlier ? { enabled: false, reason: dingTalk.detail !== null ? `这是钉钉里的对话，在这里只能查看。要让它回答，请在钉钉里 @ 它。` : `This is an earlier conversation. Talk to ${agent?.name ?? "the Agent"} in its own conversation: “Back to ${agent?.name ?? "the Agent"}”.`, canCancel: liveGate.canCancel, ...(liveGate.cancelling === true ? { cancelling: true } : {}) } : liveGate
  // Pictures in an ordinary conversation (phase G4): only with an engine that takes them, an Agent of that engine, and a conversation that can be written to.
  const imagesOk = bot?.kind === "voxloom" && (bot.capabilities?.runImages === true || bot.capabilities?.runUploads === true) && agent !== null && agent.kind !== "a2a" && conversationId !== null && !earlier
  const imagesReason = bot?.kind === "voxloom" && bot.capabilities?.runImages !== true && bot.capabilities?.runUploads !== true && agent !== null && agent.kind !== "a2a" ? engineWords(NO_RUN_IMAGES) : null
  const staging = useStaging(imagesOk && state.groups.selected === null ? `run:${conversationId}` : null)
  // ---- the first-run welcome: only when VoxLoom has no configured models at all
  const modelsConfigured = agentModel.choices !== null && agentModel.choices.length > 0
  const firstRun = welcome(status, bot, { canAddModel: openAddModel !== undefined, hasConfiguredModels: modelsConfigured })
  const showingWelcome = showWelcome(firstRun, { conversationId, earlier, turnsCount: visibleTurns(chat).length, agent, modelsLoading: agentModel.loading })
  const showingComposer = showingConversation && conversationId !== null && !showingWelcome
  const floatingDetails = compact && overlay && showingComposer && ownedSettingsTarget !== null
  const quickFill = showingComposer && gate.enabled ? (prompt: string) => {
    if (!composerRef.current) return
    const { text } = drafts.get(composerKey).snapshot()
    const combined = text ? `${text}\n\n${prompt}` : prompt
    const limit = activeTurn(chat)?.status === "waiting_input" ? LIMITS.reply : LIMITS.input
    if (combined.length > limit) {
      window.alert(`Adding this prompt would exceed the ${limit} character limit. Shorten your draft and try again.`)
      return
    }
    // Composer.fill focuses the text after its covering panels have closed.
    setSettingsTarget(null)
    setOverlay(false)
    composerRef.current.fill(combined)
  } : undefined
  const [pictureNote, setPictureNote] = useState<{ scope: string; text: string } | null>(null)
  const dropScope = showingConversation ? `run:${conversationId}` : `${state.view}:${state.groups.selected ?? ""}`
  const canDropAttachments = showingComposer && imagesOk && gate.enabled
  const drop = useDropZone(canDropAttachments, (files) => { void staging.drop(files) }, () => {
    const text = !showingComposer ? "Drop files into a conversation to attach them."
      : imagesOk ? gate.reason ?? "Files cannot be attached right now."
      : imagesReason ?? "Open a conversation with an Agent that can receive files or pictures."
    setPictureNote({ scope: dropScope, text })
  })
  const dropNotice = pictureNote?.scope === dropScope && (
    <p className="note warn" role="alert">{pictureNote.text} <button type="button" className="quiet" onClick={() => setPictureNote(null)}>Dismiss</button></p>
  )
  const hint = setupHint(bot, state.onboarding, conversationId, agent?.name ?? null)
  const endSetup = (): void => {
    if (conversationId === null) return
    dispatch({ type: "onboarding", conversations: state.onboarding.filter((id) => id !== conversationId) })
    void unwrap(window.flybots.setOnboarding(conversationId, false)).then((r) => { if (r.ok) dispatch({ type: "onboarding", conversations: r.value.conversations }) })
  }
  const askAgain = { askAgain: () => { void send(ONBOARDING_ASK_AGAIN_INPUT) }, canAskAgain: gate.enabled && activeTurn(chat) === null }
  const show = (view: View | "settings", tab: SettingsTab = "general"): void => {
    if (view === "settings") setSettingsTab(tab)
    dispatch({ type: "show_view", view })
  }
  const showNetworkSettings = (): void => { setNetworkSettings(true); show("network") }
  const inSettings = state.settingsOpen || isSettingsView(state.view)
  // Where "back" goes: the last page outside the settings menu.
  const beforeSettings = useRef<View>("chat")
  const settingsButton = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (!inSettings) { beforeSettings.current = state.view; setPickedEngine(null) } }, [inSettings, state.view])
  useEffect(() => { if (state.view !== "network") setNetworkSettings(false) }, [state.view])
  const leaveSettings = (): void => {
    flushSync(() => show(beforeSettings.current))
    settingsButton.current?.focus({ preventScroll: true })
  }
  const settingsBot = settingsEngine(state.bots, bot)
  const unreadByBotWithDrafts = (() => {
    if (botId === null || pendingTwinDrafts.length === 0) return news
    const pendingAgentIds = new Set(pendingTwinDrafts.map((d) => d.agentId))
    const current = new Set(news[botId] ?? [])
    for (const candidate of state.agents) {
      if (candidate.owned && pendingAgentIds.has(candidate.agentId) && !viewingAgentThread(state, botId, candidate)) {
        current.add(candidate.ref)
      }
    }
    return { ...news, [botId]: [...current] }
  })()
  const agentTwinDrafts = agent !== null && agent.owned
    ? pendingTwinDrafts.filter((draft) => draft.agentId === agent.agentId)
    : []
  const agentTwinActive = agent !== null && agent.owned
    ? twinDrafts.active.filter((run) => run.agentId === agent.agentId)
    : []
  const deleteAgentTarget = async (targetBot: BotView, targetAgent: AgentView | undefined): Promise<string | null> => {
    if (targetBot.kind === "acp" || targetBot.kind === "a2a") {
      const r = await unwrap(window.flybots.removeBot(targetBot.id))
      if (!r.ok) return r.error.message
      await readBots()
      if (botId === targetBot.id) setSettingsTarget(null)
      return null
    }
    if (targetAgent === undefined) return "No Agent selected."
    if (targetAgent.kind === "a2a") {
      const r = await unwrap(window.flybots.removeA2aAgent(targetBot.id, targetAgent.ref))
      if (!r.ok) return r.error.message
      await readAgents(targetBot.id, false, true)
      if (targetBot.id === botId && targetAgent.ref === agent?.ref) setSettingsTarget(null)
      return null
    }
    const r = await unwrap(window.flybots.deleteAgent(targetBot.id, targetAgent.ref))
    if (!r.ok) return r.error.message
    await readAgents(targetBot.id, false, true)
    if (targetBot.id === botId && targetAgent.ref === agent?.ref) setSettingsTarget(null)
    return null
  }

  const confirmDeleteDialog = async (): Promise<void> => {
    if (deleteDialog === null || deleteDialog.busy) return
    const { bot: targetBot, agent: targetAgent } = deleteDialog
    setDeleteDialog({ bot: targetBot, agent: targetAgent, busy: true, error: null })
    const err = await deleteAgentTarget(targetBot, targetAgent)
    if (err !== null) {
      setDeleteDialog({ bot: targetBot, agent: targetAgent, busy: false, error: err })
      return
    }
    setDeleteDialog(null)
  }

  const openQca = async () => {
    const unsent = drafts.hasAnyText() || contactThreads.hasUnsent() || teamThreads.hasUnsent() || staging.staged.length > 0 || groupAttachments
      || Object.values(state.chats).some(chat => chat.queued?.length)
      || Object.values(state.groups.timelines).some(timeline => timeline.pending.some(post => post.status !== "queued"))
    if (unsent && !window.confirm("Switch to the QCA workspace? Unsent drafts, queued messages and attachments in this workspace will be discarded.")) return
    const result = await window.flybots.appPage("qca").catch(() => null)
    if (!result?.ok) setWorkspaceError(result?.error.message ?? "Could not switch workspaces. Try again or reopen Flybots.")
  }
  const openAgent = (id: string, ref: string | undefined) => {
    if (id !== botId || ref === undefined) dispatch({ type: "select_bot", id })
    if (ref !== undefined) { dispatch({ type: "select_agent", ref }); show("chat") }
    else if (id === botId && state.groups.selected !== null) dispatch({ type: "open_thread", now: Date.now() })
  }
  const openGroup = (id: string, groupId: string) => dispatch({ type: "select_group", botId: id, groupId })
  const openEarlier = (id: string) => { dispatch({ type: "select_conversation", id }); show("chat") }
  const openDestination = (target: Destination) => {
    switch (target.kind) {
      case "linked": return openLinked(target.id)
      case "agent": return openAgent(target.botId, target.ref)
      case "group": return openGroup(target.botId, target.groupId)
      case "earlier": return openEarlier(target.id)
      case "page": return show(target.view, target.tab)
    }
  }
  const createAgent = (host: BotView) => {
    dispatch({ type: "select_bot", id: host.id })
    newAgent.open(host.id, false, host.capabilities?.changeFields === true)
  }
  const importAgent = (host: BotView) => {
    dispatch({ type: "select_bot", id: host.id })
    setImportTarget({ host, navigation: navigation.current })
  }
  useLayoutEffect(() => { setOverlay(false) }, [compact, state.view, conversationId, state.groups.selected, ownedSettingsTarget])
  useLayoutEffect(() => {
    if (floatingDetails) {
      layoutRef.current?.querySelector<HTMLButtonElement>(".sidebar-close")?.focus({ preventScroll: true })
    } else if (restoreDetailsFocus.current) {
      // An explicit dismissal returns to the toggle once React has removed inert.
      // Navigation and prompt insertion have their own focus destinations.
      restoreDetailsFocus.current = false
      layoutRef.current?.querySelector<HTMLButtonElement>(".header-sidebar-toggle")?.focus({ preventScroll: true })
    }
  }, [floatingDetails, sidebarOpen])
  useEffect(() => {
    if (!floatingDetails) return
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (event.target instanceof Element && event.target !== document.body && !layoutRef.current?.contains(event.target)) return
      if (document.querySelector('dialog[open], [role="dialog"]:not([hidden])')) return
      closeDetails()
    }
    document.addEventListener("keydown", close)
    return () => document.removeEventListener("keydown", close)
  }, [floatingDetails, closeDetails])
  const pages = navigationPages(bot, engineBot)
  const engineSecrets = engineBot?.capabilities?.changes === true && engineBot.capabilities.changeFields === true
  const engineChoice = { engines: enginesOf(state.bots), onEngine: setPickedEngine }
  const localHost = state.bots.find(entry => entry.id === "voxloom")
  const localAgents = shownGroups.voxloom?.agents ?? (botId === "voxloom" ? state.agents : [])
  const openLinked = (id: string) => {
    setLinkedId(id)
    show("linked")
  }
  const openContacts = () => { setPeopleTab("contacts"); show("contacts") }
  const openLinks = () => { setPeopleTab("links"); show("contacts") }
  const peopleTabs = <PeopleTabs teams={peopleTab === "teams"} links={peopleTab === "links"}
    onSwitch={teams => setPeopleTab(teams ? "teams" : "contacts")} {...(((pmLink && links.contacts.length > 0) || pmHub || peopleTab === "links") && { onLinks: openLinks })} />
  const publishAgent = (target: AgentView, options?: { rotate?: boolean; autoCopy?: boolean }) => {
    if (sharingInProgress.current) return
    sharingInProgress.current = true
    setSharing({ message: options?.rotate ? `正在重置 ${target.name} 的名片…` : `正在为 ${target.name} 生成分享名片…`, error: false })
    void unwrap(window.flybots.publishA2a({ ownerAccountId: target.ownerAccountId, agentId: target.agentId, ...(options?.rotate === true ? { rotate: true } : {}) })).then(async (result) => {
      if (result.ok && result.value.status === "ready") {
        setA2aShareTarget(target)
        setA2aShare(result.value)
        setInvitesRefreshKey((k) => k + 1)
        if (options?.autoCopy === true) {
          await window.flybots.copyA2aShare(result.value.handle).catch(() => undefined)
        }
        setSharing(null)
      } else {
        setSharing(result.ok ? null : { message: `${target.name} · ${result.error.message}`, error: true })
      }
    }).finally(() => { sharingInProgress.current = false })
  }
  const totalChangesBadge = pendingCount(state.changes, now) + pendingTwinDrafts.length
  return (
    <div className="app">
      <aside className="sidebar">
        {inSettings && <div className="sidebar-navigation"><ExitFullscreen api={window.flybots} /></div>}
        {inSettings && <SettingsMenu pages={pages} view={state.settingsOpen ? "settings" : state.view} tab={settingsTab} updateAvailable={updateAvailable} onPick={show} onBack={leaveSettings} />}
        <div className="sidebar-browse" hidden={inSettings}>
        <div className="sidebar-top">
          <ExitFullscreen api={window.flybots} />
          <QuickSwitch onPick={openDestination} source={{
            bots: state.bots, agents: shownGroups, groups: state.groups.list.rows.map((row) => ({ ...row, name: people.chats.get(row.groupId) ?? row.name })), selectedGroup: visibleGroupId,
            linked: links.contacts.map(({ id, name }) => ({ id, name, draft: drafts.hasText(`pm:${id}`) })),
            unread: unreadByBotWithDrafts, earlier: selectedLink ? [] : rows, pages, agentDraft, groupDraft,
          }} />
          <button type="button" className="sidebar-card-btn" aria-label="粘贴名片" title="粘贴名片（Agent / 联系人 / 群聊 / 团队）" onClick={() => setPasteCardOpen(true)}>
            <Icon name="scan" size={15} />
          </button>
        </div>
        <nav className="sidebar-menu" aria-label="工作区">
          {pages.filter((page) => page.group === undefined).map(({ view, label, icon }) => {
            const waiting = view === "contacts" ? people.waiting : view === "changes" ? totalChangesBadge : 0
            return <button key={view} type="button" className="row" aria-current={(state.view === view || view === "chat" && selectedLink) ? "page" : undefined} onClick={() => view === "contacts" && peopleTab === "links" ? openContacts() : view === "chat" && selectedLink ? openLinked(selectedLink) : show(view)}>
              <Icon name={icon} size={14} /><span className="sidebar-nav-label">{label}</span>
              {waiting > 0 && <span className="badge" aria-label={view === "contacts" ? `${waiting} 个申请或邀请等你处理` : `${waiting} 项等你确认`}>{waiting}</span>}
            </button>
          })}
        </nav>
        <BotRail linked={{ contacts: [...hubRailContacts, ...links.contacts], selected: selectedLink, open: openLinked, hasDraft: id => drafts.hasText(`pm:${id}`), remove: (id) => { if (id.startsWith("hub:")) return; void links.call({ op: "remove", contactId: id }); if (selectedLink === id) { setLinkedId(null); show("chat") } } }} hasDraft={agentDraft} showSelection={showingConversation} bots={state.bots} selectedBotId={botId} groups={shownGroups} selectedRef={state.groups.selected === null ? state.selectedAgentRef : null} status={state.status} unreadByBot={unreadByBotWithDrafts}
          onSelectBot={id => openAgent(id, undefined)} onReadGroup={readAgentGroup} onReadThreads={readConversations}
          onSelect={openAgent}
          onExport={(target) => { if (botId !== null) bundles.openExport(botId, { ownerAccountId: target.ownerAccountId, agentId: target.agentId, name: target.name }) }} onImport={importAgent}
          onNewGroup={(owner, target) => openNewGroup(startFromAgent(state.bots, owner, target)?.host ?? undefined, [target.ref])}
          onNewAgent={createAgent}
          onDelete={(targetBot, targetAgent) => { setDeleteDialog({ bot: targetBot, agent: targetAgent, busy: false, error: null }) }}
          sharing={sharing} onPublish={publishAgent} />
        <GroupRail held={heldDrafts} chats={people.chats} bots={state.bots} list={state.groups.list} selectedGroupId={visibleGroupId}
          onSelect={openGroup} onRetry={groups.readList} hasDraft={groupDraft}
          onJoin={() => setJoining(true)}
          onNew={() => openNewGroup(defaultGroupHost(state.bots, accountBotId))} />
        {!selectedLink && state.groups.selected === null && <DingTalkChatList robots={dingTalk.robots} agentId={agent?.agentId ?? null} selected={conversationId} onSelect={openEarlier} />}
        {!selectedLink && state.groups.selected === null && <ConversationList rows={rows} selected={conversationId} inThread={!earlier} agentName={agent?.name ?? null} sessionOnly={bot !== null && !hasList && bot.kind === "a2a"} onSelect={openEarlier} onThread={() => { dispatch({ type: "open_thread", now: Date.now() }); show("chat") }} />}
        <div className="sidebar-menu sidebar-foot">
          {pmHub && (
            <button type="button" className="row" onClick={() => openLinks()} title="账号登录与跨设备 Agent 同步">
              <Icon name="users" size={14} />
              <span className="sidebar-foot-label">{pmHubState?.loggedIn ? (pmHubState.username || "账号") : "账号登录"}</span>
              {pmHubPeerCount > 0 && <span className="badge" aria-label={`${pmHubPeerCount} 个在线设备 Agent`}>{pmHubPeerCount}</span>}
            </button>
          )}
          <button type="button" className="row qca-back" onClick={() => { void openQca() }} title="离开本机 Agent，去看 Qoder 云端的 Agent">
            <Icon name="cloud" size={14} /><span className="sidebar-foot-label">Qoder 云端</span>
          </button>
          <button type="button" className="row" ref={settingsButton} onClick={() => show("settings")} title="设置">
            <Icon name="settings" size={14} /><span className="sidebar-foot-label">设置</span>
            {updateAvailable && <span className="badge" aria-label="有新版本">新</span>}
          </button>
        </div>
        </div>
      </aside>
      <main hidden={state.settingsOpen} className={`main${drop.dragging ? " dragging" : ""}`} {...drop.handlers}>
        {drop.dragging && <div className="drop-zone" role="presentation" aria-hidden="true"><span>{canDropAttachments ? "Drop to attach to your message" : "Files cannot be attached here"}</span></div>}
        {!showingComposer && dropNotice}
        {workspaceError && <div role="alert" className="note warn">{workspaceError} <button onClick={() => setWorkspaceError(null)}>Dismiss</button></div>}
        {qoderError && <div role="alert" className="note warn">{qoderError} <button onClick={() => setQoderError(null)}>Dismiss</button></div>}
        <AccountAwayBanner status={state.status} selected={{ botId: state.view === "chat" ? botId : null, agentId: state.view === "chat" && state.groups.selected === null ? agent?.agentId ?? null : null }}
          onOpen={(where, agentId) => {
            const id = where === "here" ? "voxloom" : accountBotId
            const ref = id === undefined ? undefined : latest.current.railGroups[id]?.agents.find((candidate) => candidate.agentId === agentId)?.ref
            if (id !== undefined && ref !== undefined) openAgent(id, ref)
          }}
          onChanged={refreshStatus} />
        <UpdateBanner
          update={releaseUpdate}
          dismissedKey={dismissedUpdateKey}
          onDownload={() => { void unwrap(window.flybots.downloadReleaseUpdate()).then((r) => { if (r.ok) setReleaseUpdate(r.value) }) }}
          onOpenPage={() => { void window.flybots.openReleasePage() }}
          onDismiss={(key) => setDismissedUpdateKey(key)}
        />
        <A2aApprovalBanner items={a2aApprovals} botName={(id) => state.bots.find((b) => b.id === id)?.name ?? null} onDismiss={(item) => setA2aApprovals((items) => items.filter((i) => !(i.botId === item.botId && i.taskId === item.taskId)))} />
        {state.view === "changes" && <ChangesView bot={bot} changes={state.changes} actions={changeActions} twinDrafts={twinDrafts} onRefresh={() => { void changes.refresh(); void twinDrafts.refresh() }} onClearSettled={() => dispatchChange({ type: "inbox_clear_settled" })} />}
        {state.view === "models" && <ModelsPage key={engineBot?.id} bot={engineBot} {...engineChoice} status={statusFor(state.status, engineBot?.id ?? null)} refreshKey={modelsRefreshKey} onAddModel={engineSecrets ? () => { void addModel.open(engineBot.id, "status") } : undefined} onAddImagegen={engineSecrets && engineBot.capabilities?.imagegen === true ? () => setAddImagegenOpen(true) : undefined} onConnectTOne={engineSecrets ? () => addModel.openTOne(engineBot.id, "status") : undefined} onModelChanged={reloadAfterModel} voice={voiceSettings} onVoice={setVoiceSettings} onAddVoice={() => setAddVoiceOpen(true)} />}
        {state.view === "extensions" && <ExtensionsPage key={engineBot?.id} bot={engineBot} {...engineChoice} agents={engineIsSelected ? state.agents : state.railGroups[engineBot.id]?.agents ?? []} refreshKey={extensionsRefreshKey} oauthEntries={engineOAuth.entries} onAuthorizeOAuth={engineOAuthSupported ? (serverId) => { void engineOAuth.authorize(serverId) } : undefined} onChanged={() => { if (engineBot !== null) void readAgents(engineBot.id, false, true); setExtensionsRefreshKey(k => k + 1) }} />}
        {state.view === "contacts" && peopleTab === "links" && (pmLink || pmHub) && <section className="contacts-workspace" aria-label="Agent links (PM)">
          <header className="ct-toolbar">{peopleTabs}</header>
          <div className="ct-agent-links">
            {pmHub && <PmHubAccountCard onOpenContact={openLinked} />}
            {pmLink && (pmHub
              ? <details className="pm-legacy-details"><summary>高级：手动配对与旧中继</summary><PmPanel route="flybots:inbox" call={links.call} onOpenContact={openLinked} /></details>
              : <PmPanel route="flybots:inbox" call={links.call} onOpenContact={openLinked} />)}
          </div>
        </section>}
        {state.view === "contacts" && peopleTab === "teams" && <TeamsPanel threads={teamThreads} onNewGroup={({ botId: homeId, name, friends, agentIds }) => openNewGroup(state.bots.find((candidate) => candidate.id === homeId),
          (state.railGroups[homeId]?.agents ?? []).filter((candidate) => candidate.owned && agentIds.includes(candidate.agentId)).map((candidate) => candidate.ref), { name, friends })} onOpenNetwork={() => showNetworkSettings()}
          tabs={peopleTabs} agentsOf={(id) => state.railGroups[id]?.agents ?? []} />}
        {state.view === "contacts" && peopleTab === "contacts" && <ContactsPanel agentsOf={(id) => state.railGroups[id]?.agents ?? []} threads={contactThreads}
          tabs={peopleTabs}
          onOpenNetwork={() => showNetworkSettings()}
          onOpenGroup={(targetBotId, groupId) => { void groups.readList(); openGroup(targetBotId, groupId) }} />}
        {state.view === "computers" && <ComputersPage status={state.status} bots={state.bots} readBots={readBots} />}
        {state.view === "network" && <NetworkPage initialSection={networkSettings ? "settings" : "mine"}
          status={state.status} bots={state.bots} agents={localAgents}
          invitesRefreshKey={invitesRefreshKey} readBots={readBots}
          onAgentsChanged={() => { void readAgentGroup("voxloom") }}
          onOpenContacts={openContacts}
          onOpenBot={(id, ref) => openAgent(id, ref ?? state.railGroups[id]?.agents[0]?.ref)}
          onImport={localHost && (() => setImportTarget({ host: localHost, navigation: navigation.current }))}
          onCreateAgent={localHost && (() => createAgent(localHost))}
          sharingNotice={sharing} onShareAgent={publishAgent}
        />}
        {selectedLink && selectedLink.startsWith("hub:") && <PmHubConversation key={selectedLink} contactId={selectedLink} pmHubState={pmHubState}
          draft={drafts.get(`pm:${selectedLink}`)} manage={openLinks} />}
        {selectedLink && !selectedLink.startsWith("hub:") && <LinkedConversation key={selectedLink} id={selectedLink} links={links}
          draftFor={task => drafts.get(`pm:${selectedLink}${task ? ":" + task : ""}`)} manage={openLinks} />}
        {state.view === "chat" && (showsGroup(state) ? <GroupView key={state.groups.selected} chatWith={people.chats.get(state.groups.selected ?? "")} onAttachments={setGroupAttachments} draft={drafts.get(`group:${state.groups.selected}`)} summary={selectedGroup(state)} detail={selectedGroupDetail(state)} detailError={state.groups.selected === null ? null : state.groups.detailErrors[groupKey("", state.groups.selected)] ?? null} timeline={selectedTimeline(state)} agents={state.agents} agentsByBot={state.railGroups} bots={state.bots} botId={selectedGroupBot(state)} api={groups} /> : showingWelcome && firstRun !== null
          ? <>
            {ownedSettingsTarget !== null && <ConversationHeader agentName={agent?.name ?? null} agentRef={agent?.ref} icon={agent?.icon} newGroup={headerNewGroup} onOpenSettings={() => setSettingsTarget(ownedSettingsTarget)} />}
            <WelcomeCard welcome={firstRun} onAddModel={openAddModel === undefined ? undefined : () => openAddModel("status")}
              onConnectTOne={firstRun.discoverModels && openAddModel !== undefined && botId !== null ? () => addModel.openTOne(botId, "status") : undefined}
              onModelEnabled={reloadAfterModel} />
          </>
          : conversationId === null
            ? <>
              {ownedSettingsTarget !== null && <ConversationHeader agentName={agent?.name ?? null} agentRef={agent?.ref} icon={agent?.icon} newGroup={headerNewGroup} onOpenSettings={() => setSettingsTarget(ownedSettingsTarget)} />}
              <WorkspacePlaceholder bot={bot} status={status} catalog={bot ? state.railGroups[bot.id] : undefined} error={status === null ? statusError ?? catalogError : catalogError}
                onRetry={async () => {
                  if (status === null) await refreshStatus()
                  await refreshBots()
                  if (bot && ready) await readAgents(bot.id, true, true)
                }}
                onNew={createAgent} onImport={importAgent} onSettings={() => show("settings", "engine")} onNetwork={() => show("network")} />
            </>
          : <div className="conversation-layout" ref={layoutRef}>
            <div className="conversation-chat" inert={floatingDetails}>
              <ConversationHeader
                publicProfile={bot?.kind === "voxloom" && agent !== null && agent.owned && agent.kind !== "a2a" ? undefined : agent?.publicProfile}
                newGroup={bot?.kind === "voxloom" && agent !== null && agent.owned && agent.kind !== "a2a" ? undefined : headerNewGroup}
                agentName={agent?.name ?? null} agentRef={agent?.ref} icon={agent?.icon} onIcon={agent === null || botId === null ? undefined : (icon) => { void unwrap(window.flybots.setAgentIcon(botId, agent.ref, icon)).then(async (r) => { if (!r.ok) return; await readAgents(botId, false, true) }) }}
                computer={headerComputer}
                model={headerModel}
                onOpenSettings={bot?.kind === "voxloom" && agent !== null && agent.owned && agent.kind !== "a2a" || ownedSettingsTarget === null ? undefined : () => setSettingsTarget(ownedSettingsTarget)}
                effort={headerEffort}
                memory={personalMemoryEnabled ? personalMemory : undefined}
                newTopic={canStartNewTopic ? {
                  inTopic,
                  disabled: newTopicBusy || newTopicEmpty,
                  onStart: () => { dispatch({ type: "new_topic", id: createTopicThreadId(), now: Date.now() }) },
                  onReturnMain: () => { dispatch({ type: "open_thread", now: Date.now() }) },
                } : undefined}
                a2aInbox={a2aInboxEnabled ? a2aInbox : undefined}
                onQuickFillInbox={quickFill}
                sidebarOpen={sidebarOpen}
                onToggleSidebar={bot?.kind === "voxloom" && agent !== null && agent.owned && agent.kind !== "a2a" ? () => setSidebarOpen((open) => !open) : undefined}
                remoteA2a={bot?.kind === "voxloom" && agent !== null && agent.kind === "a2a" && botId !== null ? {
                  summary: agent.a2aSummary ?? { host: "remote provider", auth: "none", pinned: false, allowPrivate: false, skills: [] },
                  busy: remoteBusy,
                  error: remoteError,
                  onRefresh: () => {
                    setRemoteBusy(true); setRemoteError(null)
                    void unwrap(window.flybots.refreshA2aAgent(botId, agent.ref)).then(async (r) => {
                      setRemoteBusy(false)
                      if (!r.ok) { setRemoteError(r.error.message); return }
                      await refreshAgents()
                    })
                  },
                  onRemove: () => {
                    setRemoteBusy(true); setRemoteError(null)
                    void unwrap(window.flybots.removeA2aAgent(botId, agent.ref)).then(async (r) => {
                      setRemoteBusy(false)
                      if (!r.ok) { setRemoteError(r.error.message); return }
                      await refreshAgents()
                    })
                  },
                } : undefined} />
              {hint !== null && <SetupHintBar hint={hint} onEnd={endSetup} />}
              {dingTalk.detail !== null && <DingTalkChatPanel key={`dingtalk:${conversationId}`} detail={dingTalk.detail} robot={dingTalk.robots.find((robot) => robot.chats.some((chat) => chat.conversation === conversationId)) ?? null} error={dingTalk.detailError} onClear={dingTalk.clear} />}
              <Chat key={`chat:${composerKey}`} onQuote={gate.enabled ? (quote) => drafts.get(composerKey).answer(quote) : undefined} peers={peerLook} readOnly={earlier}
                onQueuedAction={(id, action) => chatDispatch(action === "retry" ? { type: "queue_status", id, status: "waiting" } : { type: "dequeued", id })} chat={chat} agentName={agent?.name ?? null} agentIcon={builtinAgentIcon(agent?.icon, agent?.ref ?? "")} status={status} busyKeys={busyKeys} actions={actions} exchanges={exchanges} exchangeBotId={state.selectedBotId} approvals={bot?.kind === "a2a" ? "external" : "decide"} asks="docked" onContinue={gate.enabled ? (prompt) => { void send(prompt) } : undefined} onConfigureImagegen={canEnterSecrets && botId !== null && bot?.capabilities?.imagegen === true ? () => setAddImagegenOpen(true) : undefined} {...(bot?.capabilities?.activity === true ? { steps: { onWant: (turn) => chatDispatch({ type: "activity_want", key: turn.key }) } } : {})} {...(bot?.kind === "voxloom" ? { changes: { state: state.changes, actions: { ...changeActions, ...askAgain, agentName: agent?.name } } } : {})} />
              {hint !== null && canStartSetup(state.onboarding, conversationId, chat) && <SetupStart agentName={agent?.name ?? null} disabled={!gate.enabled} onStart={() => { void send(ONBOARDING_FIRST_INPUT) }} />}
              {botId !== null && watchAgentId !== null && <WatchDock
                watches={watchScope.rows} now={now} pending={watchScope.pending} feedback={watchScope.feedback} listError={watchScope.listError}
                onCheckNow={(watchId) => { void watches.act(botId, watchAgentId, watchId, "check") }}
                onCancel={(watchId) => { void watches.act(botId, watchAgentId, watchId, "cancel") }}
                onRefresh={() => { void refreshWatches() }}
                onDismiss={(watchId) => watches.dismiss(botId, watchAgentId, watchId)}
              />}
              <ApprovalDock agentName={agent?.name} decidesApprovals={bot?.kind !== "a2a"} chat={chat} now={now} busyKeys={busyKeys} turnActions={actions} changes={bot?.kind === "voxloom" ? { state: state.changes, actions: { ...changeActions, ...askAgain, agentName: agent?.name } } : undefined} twinDrafts={bot?.kind === "voxloom" && (agentTwinDrafts.length > 0 || agentTwinActive.length > 0) ? { drafts: agentTwinDrafts, active: agentTwinActive, busyIds: twinDrafts.busyIds, feedbackById: twinDrafts.feedbackById, onDecide: twinDrafts.decide } : undefined} />
              <DreamCard state={dream.state} agentName={agent?.name ?? "The Agent"} actions={dream} />
              {dropNotice}
              {agent !== null && <VoiceBar voice={voice} agentName={agent.name} />}
              <Composer onVoice={voice.ready ? voice.call !== null && voice.call.phase !== "ended" ? null : voice.start : undefined} key={composerKey} ref={composerRef} draft={drafts.get(composerKey)} gate={gate} agentName={agent?.name ?? null} notice={chat.notice === null ? null : noticeText(chat.notice)} onSend={send} {...(imagesOk ? { staging } : {})} imagesReason={imagesReason} onCancel={() => cancel(chat)} onDismissNotice={() => chatDispatch({ type: "dismiss_notice" })} />
            </div>
            {sidebarOpen && bot?.kind === "voxloom" && agent !== null && agent.owned && agent.kind !== "a2a" && (
              <>
              {compact && <button type="button" className="details-scrim" tabIndex={-1} aria-label="Dismiss agent details" onClick={closeDetails} />}
              <ConversationSidebar agentName={agent.name} agentRef={agent.ref} icon={agent.icon} onClose={closeDetails}
                telemetry={telemetry}
                newGroup={headerNewGroup}
                onOpenSettings={ownedSettingsTarget === null ? undefined : () => setSettingsTarget(ownedSettingsTarget)}
                publicProfile={agent.publicProfile}
                skills={agent.skills} mcpServers={agent.mcpServers} workspaceCount={agent.workspaceCount}
                schedules={activeSchedules?.rows ?? []} schedulesSupported={schedulesSupported} schedulesError={activeSchedules?.error ?? null}
                dutyPanel={botId !== null && agent.kind === "local" ? { botId, ownerAccountId: agent.ownerAccountId, agentId: agent.agentId, refreshKey: dutyRefreshKey,
                  request: dutyRequest?.key === JSON.stringify([botId, agent.ownerAccountId, agent.agentId]) ? dutyRequest : undefined, onRequestHandled: clearDutyRequest } : undefined}
                scheduleTarget={activeSchedules?.canManage === true && botId !== null ? { botId, agentId: agent.agentId, onChanged: refreshSchedules } : undefined}
                onQuickFill={quickFill}
                {...(mcpOAuthSupported ? {
                  oauthServers: [...new Set([...(agent.mcpServers ?? []).filter((id) => oauthServerIds.includes(id)), ...oauthServerIds])]
                    .map((serverId) => ({ serverId, entry: mcpOAuth.entries[serverId] })),
                  onAuthorizeOAuth: (serverId: string) => { void mcpOAuth.authorize(serverId) },
                } : {})} />
              </>
            )}
          </div>)}
      </main>
      {state.settingsOpen && <section className="main" aria-label="设置">
        <SettingsPage status={status} bot={settingsBot} update={releaseUpdate} tab={settingsTab} />
      </section>}
      {state.view === "chat" && ownedSettingsTarget !== null && settingsTarget === ownedSettingsTarget && agent !== null && botId !== null &&
        <AgentSettingsDialog key={ownedSettingsTarget} title={`${agent.name} settings`} onDismiss={() => setSettingsTarget(null)}>
          {botId === "voxloom" && agent.enabled && agent.owned && agent.kind === "local" && <PZoneSettings agent={agent} botId={botId} />}
          <VoxAgentSettings agent={agent} botId={botId} model={headerModel} effort={headerEffort}
            modelNote={settingsModelNote} canAttach={bot?.capabilities?.changes === true} canListLibrary={bot?.capabilities?.librarySkills === true}
            onRefreshAgents={refreshAgents}
            onOpenExtensions={bot?.kind === "voxloom" ? () => { setSettingsTarget(null); show("extensions") } : undefined}
            onQuickFill={quickFill}
            oauthServers={mcpOAuthSupported ? oauthServerIds.map(serverId => ({ serverId, entry: mcpOAuth.entries[serverId] })) : []}
            onAuthorizeOAuth={serverId => { void mcpOAuth.authorize(serverId) }}
            onDelete={bot?.kind === "voxloom" && bot.capabilities?.changes === true && agent.owned && agent.kind !== "a2a"
              ? () => deleteAgentTarget(bot, agent)
              : undefined} />
        </AgentSettingsDialog>}
      {deleteDialog !== null && (
        <Modal title="删除 Agent" busy={deleteDialog.busy} onClose={() => { if (!deleteDialog.busy) setDeleteDialog(null) }}>
          <p>
            确认{deleteDialog.bot.kind === "voxloom" && deleteDialog.agent?.kind !== "a2a" ? "永久删除" : "移除"}
            「<strong>{deleteDialog.agent?.name ?? deleteDialog.bot.name}</strong>」？
          </p>
          <p className="muted">
            {deleteDialog.bot.kind === "voxloom" && deleteDialog.agent?.kind !== "a2a"
              ? "删除后将一并清理该 Agent 的定时任务、授权和配置，且无法恢复。"
              : "移除后将从列表中消失，不再保留连接；可随时重新添加。"}
          </p>
          {deleteDialog.error !== null && <p className="note warn" role="alert">{deleteDialog.error}</p>}
          <div className="choices">
            <button type="button" className="danger" disabled={deleteDialog.busy} onClick={() => { void confirmDeleteDialog() }}>
              {deleteDialog.busy ? "删除中…" : "确认删除"}
            </button>
            <button type="button" disabled={deleteDialog.busy} onClick={() => setDeleteDialog(null)}>取消</button>
          </div>
        </Modal>
      )}
      <BundleDialogs bundles={bundles} />
      <A2aShareDialog
        onOpenContacts={openContacts}
        share={a2aShare}
        onRotate={a2aShare?.p2p && a2aShareTarget !== null ? () => {
          const target = a2aShareTarget
          const prevHandle = a2aShare.handle
          void window.flybots.cancelA2aShare(prevHandle)
          publishAgent(target, { rotate: true, autoCopy: true })
        } : undefined}
        onClose={() => { setA2aShare(null); setA2aShareTarget(null); setInvitesRefreshKey((k) => k + 1) }}
      />
      <PasteCardDialog
        open={pasteCardOpen}
        botId={localHost?.id ?? "voxloom"}
        onClose={() => setPasteCardOpen(false)}
        onPmImported={id => {
          void links.call({ op: "status" }).catch(() => {})
          openLinked(id)
        }}
        onAgentImported={(outcome, targetBotId) => {
          if (outcome.status === "imported_bot") {
            rememberImportedBot(outcome.bot, navigation.current)
            void readAgents(outcome.bot.id, true, true)
          } else if (outcome.status === "imported_agent") {
            void openDiscoveredAgent(targetBotId, outcome.agentRef, navigation.current)
          }
        }}
        onContactAdded={() => {
          openContacts()
        }}
        onGroupJoined={(joinedBot, groupId) => {
          void groups.readList()
          dispatch({ type: "select_group", botId: joinedBot, groupId })
          show("chat")
        }}
      />
      {qoderRequest !== null && <Modal title="添加 Qoder 云助手" busy={qoderBusy} onClose={() => setQoderRequest(null)}>
        <QcaSetupForm busy={qoderBusy} setBusy={setQoderBusy} suggestedName={qoderRequest.name} suggestedPurpose={qoderRequest.purpose} onClose={() => setQoderRequest(null)} onConnected={openQoder} />
      </Modal>}
      <ImportAgentDialog onPmImported={id => {
        void links.call({ op: "status" }).catch(() => {})
        if (navigation.current === importTarget?.navigation) openLinked(id)
      }} onOpenContacts={openContacts} open={importTarget !== null} bot={importTarget?.host ?? null}
        onClose={() => setImportTarget(null)}
        onChooseLocalBundle={(targetBotId) => { if (importTarget !== null) void bundles.startImport(targetBotId, importTarget.navigation) }}
        onRemoteImported={(outcome, targetBotId) => {
          if (importTarget === null || targetBotId !== importTarget.host.id) return
          if (outcome.status === "imported_bot") {
            rememberImportedBot(outcome.bot, importTarget.navigation)
            void readAgents(outcome.bot.id, true, true)
          } else if (outcome.status === "imported_agent") {
            void openDiscoveredAgent(targetBotId, outcome.agentRef, importTarget.navigation)
          }
        }} />
      <NewAgentDialogView state={newAgent} hosts={agentHosts(state.bots)} onHost={(id) => dispatch({ type: "select_bot", id })} {...(openAddModel === undefined ? {} : { onAddModel: () => openAddModel("new_agent") })} />
      {joining && <JoinGroupDialog onClose={() => setJoining(false)} onJoined={(joinedBot, groupId) => { setJoining(false); dispatch({ type: "select_group", botId: joinedBot, groupId }) }} />}
      {inviteGroup && <InviteDialog {...inviteGroup} onClose={() => setInviteGroup(null)} />}
      {newGroup !== null && <NewGroupDialogView dialog={newGroup} dispatch={dispatchNewGroup}
        canInvite={state.bots.find(bot => bot.id === newGroup.botId)?.capabilities?.groupInvitations === true}
        friends={people.friends.length === 0 ? [] : people.homeBotId === newGroup.botId ? people.friends : null}
        choices={state.railGroups[newGroup.botId] === undefined || qcaTargets === null ? null : newGroupChoices(newGroup)}
        agentsError={state.railGroups[newGroup.botId]?.error ?? null}
        hosts={hostMachines} openRouting={state.bots.find((bot) => bot.id === newGroup.botId)?.capabilities?.groupOpenRouting === true}
        onHost={(id) => { setNewGroup((current) => (current === null ? current : withHost(current, id))); void readAgents(id) }}
        onClose={() => setNewGroup(null)}
        onCreate={invite => {
          const choices = newGroupChoices(newGroup)
          const payload = createPayload(newGroup, choices)
          if (payload === null) return
          dispatchNewGroup({ type: "creating" })
          void groups.create(newGroup.botId, payload).then(result => {
            if (!result.ok) return dispatchNewGroup({ type: "failed", message: result.error.message })
            setNewGroup(null)
            const { groupId } = result.value
            void Promise.all(newGroup.friends.map(async (contactId) => ({ contactId, invited: await window.flybots.inviteContactToGroup(contactId, { groupId }) }))).then((answers) => {
              const failed = answers.flatMap(({ contactId, invited }) => invited.ok ? [] : [`${people.friends.find((friend) => friend.contactId === contactId)?.name ?? "好友"}：${engineWords(invited.error.message)}`])
              const asked = answers.flatMap(({ invited }) => invited.ok && invited.value.state === "pending" ? [invited.value.contactName] : [])
              if (failed.length + asked.length > 0) setWorkspaceError(`群已建好。${asked.length > 0 ? `${asked.join("、")} 还没进群，要对方在「联系人」里接受邀请。` : ""}${failed.length > 0 ? `有人没拉进来：${failed.join(" ")} 可以在「成员」里再邀请一次。` : ""}`)
            })
            if (invite) setInviteGroup({ botId: newGroup.botId, groupId: result.value.groupId })
          })
        }} />}
      <AddModelDialogView state={addModel} />
      {addVoiceOpen && <AddVoiceDialog botId={engineBot?.capabilities?.providerKeyReuse === true ? engineBot.id : null} onClose={() => setAddVoiceOpen(false)} onAdded={closeAddVoice} />}
      <AddImagegenDialog open={addImagegenOpen} botId={engineBot?.id ?? null} shareKeys={engineBot?.capabilities?.providerKeyReuse === true} onClose={() => setAddImagegenOpen(false)} onConfigured={() => { reloadAfterModel() }} />
      <StatusLine status={status} onRetry={async () => {
        const result = await window.flybots.retrySidecar(botId ?? undefined).catch(() => null)
        if (!result?.ok) setWorkspaceError(result?.error.message ?? "Could not restart the engine. Reopen Flybots and try again.")
      }} onAddModel={openAddModel === undefined ? undefined : () => openAddModel("status")} hasConfiguredModels={modelsConfigured} modelLoading={bot?.kind === "voxloom" && agentModel.executorLoading} onOpenModels={bot?.kind === "voxloom" ? () => show("models") : undefined} />
      <BuiltinIme />
    </div>
  )
}
function noticeText(error: IpcError): string {
  if (error.code === "conversation_busy") return "The Agent is still answering an earlier message. Your draft is still here."
  if (error.code === "steer_not_accepted" || error.code === "run_not_ready") return error.message
  if (error.code === "revision_conflict") return "The run changed in the meantime; try again."
  if (error.code === MODEL_PENDING_CODE) return MODEL_PENDING_TEXT
  return `${error.message} (${error.code})`
}
