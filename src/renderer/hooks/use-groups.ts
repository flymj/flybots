// The effects of group chat: reading the group lists (on start, on a hint, on focus, as a slow safety net), the live subscription of the
// selected group, the read marker while it is looked at, and the calls the group view and the dialogs make. The state is in
// state/groups.ts; which window may call what, and what is checked, is decided in the main process.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import type { GroupFilesPatch, StagedView } from "../../shared/attachments.ts"
import { GROUP_LIMITS, type GroupDetailView, type GroupRoutingView, type GroupStopView, type GroupStreamView } from "../../shared/groups.ts"
import type { AccountHint, AgentTarget } from "../../shared/ipc.ts"
import { engineReady, type AppStatus, type IpcError } from "../../shared/model.ts"
import { agentPollMs } from "../state/account-refresh.ts"
import { selectedGroupBot, type AppAction, type AppState } from "../state/app-state.ts"
import { GroupDeletions } from "../state/group-deletions.ts"
import { managementProblem } from "../state/group-members.ts"
import { groupKey, groupReadsForHint, timelineHasEarlier } from "../state/groups.ts"

const READ_DEBOUNCE_MS = 400
const DETAIL_DEBOUNCE_MS = 200

export interface UseGroupsOptions {
  state: AppState
  status: AppStatus | null
  dispatch(action: AppAction): void
  /** The window shows the chat view and is being looked at. */
  watching: boolean
}

export type Outcome<T> = { ok: true; value: T } | { ok: false; error: IpcError }

export function useGroups({ state, status, dispatch, watching }: UseGroupsOptions) {
  const latest = useRef(state)
  latest.current = state
  const statusRef = useRef(status)
  statusRef.current = status
  const send = useCallback((action: AppAction) => dispatch(action), [dispatch])

  const groupBots = state.bots.filter((bot) => bot.kind === "voxloom" && bot.capabilities?.groups === true && engineReady(status, bot.id))
  const botsKey = groupBots.map((bot) => bot.id).join("\0")
  const accountEvents = groupBots.some((bot) => bot.capabilities?.accountEvents === true)

  // ---- the list: ONE list for the person, merged across the engines by the main process (a group seen through its home and its copies is one row)
  const reads = useRef(0)
  const readList = useCallback(async () => {
    const generation = ++reads.current
    send({ type: "groups", action: { type: "list_loading" } })
    const result = await window.flybots.listGroups()
    if (reads.current !== generation) return
    if (result.ok) send({ type: "groups", action: { type: "list", rows: result.value } })
    else if (result.error.code === "unsupported") send({ type: "groups", action: { type: "list_unsupported" } })
    else send({ type: "groups", action: { type: "list_failed", error: result.error } })
  }, [send])
  const readListRef = useRef(readList)
  readListRef.current = readList

  useEffect(() => {
    if (botsKey === "") return
    void readListRef.current()
    const refresh = (): void => { if (!document.hidden) void readListRef.current() }
    const timer = setInterval(refresh, agentPollMs(accountEvents ? { accountEvents: true } : null))
    window.addEventListener("focus", refresh)
    return () => { clearInterval(timer); window.removeEventListener("focus", refresh) }
  }, [botsKey, accountEvents])

  // ---- the selected group: its detail, and its live subscription
  const readDetail = useCallback(async (botId: string, groupId: string): Promise<GroupDetailView | null> => {
    const result = await window.flybots.getGroup(botId, groupId)
    if (result.ok) { send({ type: "groups", action: { type: "detail", botId, detail: result.value } }); return result.value }
    send({ type: "groups", action: { type: "detail_failed", botId, groupId, error: result.error } })
    if (result.error.code === "not_found") { send({ type: "groups", action: { type: "forget", botId, groupId } }); void readListRef.current() }
    return null
  }, [send])
  const detailTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refreshDetailSoon = useCallback((botId: string, groupId: string) => {
    if (detailTimer.current !== null) clearTimeout(detailTimer.current)
    detailTimer.current = setTimeout(() => { detailTimer.current = null; void readDetail(botId, groupId) }, DETAIL_DEBOUNCE_MS)
  }, [readDetail])
  useEffect(() => () => { if (detailTimer.current !== null) clearTimeout(detailTimer.current) }, [])

  /** What the main process sends for the groups this window has open: events into the timeline, the state of the stream, and a reread when the members or settings changed. */
  useEffect(() => window.flybots.onGroupEvent((message: GroupStreamView) => {
    const { botId, groupId } = message
    if (message.type === "event") {
      send({ type: "groups", action: { type: "timeline", botId, groupId, action: { type: "events", events: [message.event] } } })
      const t = message.event.type
      if (t === "member.joined" || t === "member.left" || t === "people.changed" || t === "member.removed" || t === "settings.changed" || t === "turn.waiting" || t === "pin.proposed" || t === "pin.added" || t === "pin.rejected" || t === "pin.removed" || t === "file.removed" || (message.event.type === "message.posted" && (message.event.attachments?.length ?? 0) > 0)) refreshDetailSoon(botId, groupId)
    } else if (message.type === "linkClosed") {
      refreshDetailSoon(botId, groupId)
    } else if (message.type === "live") {
      send({ type: "groups", action: { type: "timeline", botId, groupId, action: { type: "live", frame: message.frame } } })
    } else {
      send({ type: "groups", action: { type: "timeline", botId, groupId, action: { type: "stream", state: message.state, closed: message.closed, message: message.message } } })
      if (message.state === "closed" && (message.closed === "deleted" || message.closed === "gone")) { send({ type: "groups", action: { type: "forget", botId, groupId } }); void readListRef.current() }
    }
  }), [send, refreshDetailSoon])

  // The group's bot is a hint (where it was last read); the subscription belongs to the group, and the main process moves it between engines.
  const botId = selectedGroupBot(state)
  const groupId = state.groups.selected
  const canOpen = groupId !== null && botsKey !== ""
  const botRef = useRef(botId)
  botRef.current = botId
  useEffect(() => {
    const botId = botRef.current
    if (!canOpen || botId === null || groupId === null) return
    let live = true
    void (async () => {
      const detail = await readDetail(botId, groupId)
      if (!live || detail === null) return
      const known = latest.current.groups.timelines[groupKey(botId, groupId)]
      const tailStart = Math.max(0, detail.headSeq - GROUP_LIMITS.tail)
      // What the window already holds is continued; if it is older than what a new subscription replays, it starts again (a gap is never shown as a log).
      if (known !== undefined && known.applied > 0 && known.applied < tailStart) send({ type: "groups", action: { type: "reset_timeline", botId, groupId } })
      const after = known !== undefined && known.applied >= tailStart ? known.applied : tailStart
      send({ type: "groups", action: { type: "timeline", botId, groupId, action: { type: "seed_turns", turns: detail.activeTurns } } })
      send({ type: "groups", action: { type: "timeline", botId, groupId, action: { type: "seed_waits", waits: detail.waiting, headSeq: detail.headSeq } } })
      const opened = await window.flybots.openGroup(botId, groupId, after)
      if (!live) return
      if (!opened.ok) send({ type: "groups", action: { type: "timeline", botId, groupId, action: { type: "stream", state: "closed", closed: "failed", message: opened.error.message } } })
      else if (detail.headSeq === 0) send({ type: "groups", action: { type: "timeline", botId, groupId, action: { type: "events", events: [] } } })
    })()
    return () => { live = false; void window.flybots.closeGroup(botId, groupId) }
  }, [canOpen, groupId, readDetail, send])

  // ---- the read marker: advanced while the group is looked at
  const readSent = useRef(new Map<string, number>())
  const timeline = botId !== null && groupId !== null ? state.groups.timelines[groupKey(botId, groupId)] : undefined
  const applied = timeline?.applied ?? 0
  useEffect(() => {
    if (!watching || botId === null || groupId === null || applied === 0) return
    const key = groupKey(botId, groupId)
    const advance = (): void => {
      if (document.hidden || !document.hasFocus() || (readSent.current.get(key) ?? 0) >= applied) return
      readSent.current.set(key, applied)
      void window.flybots.readGroup(botId, groupId, applied).then((result) => { if (result.ok) send({ type: "groups", action: { type: "read", botId, groupId, readSeq: result.value.readSeq, unread: result.value.unread } }) })
    }
    const timer = setTimeout(advance, READ_DEBOUNCE_MS)
    window.addEventListener("focus", advance)
    return () => { clearTimeout(timer); window.removeEventListener("focus", advance) }
  }, [watching, botId, groupId, applied, send])

  // ---- hints from the engine's account stream
  const onHint = useCallback((hint: AccountHint) => {
    const asked = groupReadsForHint(hint)
    if (!asked.list && asked.groupId === undefined) return
    const target = latest.current.bots.find((candidate) => candidate.id === hint.botId)
    if (target?.kind !== "voxloom" || target.capabilities?.groups !== true) return
    if (asked.list) void readListRef.current()
    if (asked.groupId !== undefined && latest.current.groups.selected === asked.groupId) refreshDetailSoon(selectedGroupBot(latest.current) ?? hint.botId, asked.groupId)
  }, [refreshDetailSoon])

  // ---- what the group view and the dialogs do
  const submit = useCallback(async (bid: string, gid: string, eventId: string, text: string, mentions: AgentTarget[], files: readonly StagedView[] = []): Promise<void> => {
    const result = await window.flybots.postGroupMessage(bid, gid, { eventId, text, ...(mentions.length === 0 ? {} : { mentions }), ...(files.length === 0 ? {} : { attachments: files.map((file) => file.handle) }) })
    // A post a copy of the group took into its outbox (the home is away) is not logged yet: it waits, shown as such, until the logged event arrives.
    if (result.ok && result.value.queued) send({ type: "groups", action: { type: "timeline", botId: bid, groupId: gid, action: { type: "post_queued", eventId } } })
    else if (result.ok) send({ type: "groups", action: { type: "timeline", botId: bid, groupId: gid, action: { type: "events", events: [result.value.event] } } })
    else send({ type: "groups", action: { type: "timeline", botId: bid, groupId: gid, action: { type: "post_failed", eventId, error: result.error } } })
  }, [send])
  const post = useCallback(async (text: string, mentions: AgentTarget[], files: readonly StagedView[] = []): Promise<boolean> => {
    const s = latest.current
    const bid = selectedGroupBot(s)
    if (bid === null || s.groups.selected === null) return false
    const gid = s.groups.selected
    const eventId = `fb-${crypto.randomUUID()}`
    send({ type: "groups", action: { type: "timeline", botId: bid, groupId: gid, action: { type: "post_start", post: { eventId, text, mentions, at: Date.now(), status: "sending", ...(files.length === 0 ? {} : { files: [...files] }) } } } })
    await submit(bid, gid, eventId, text, mentions, files)
    return true
  }, [send, submit])
  const retry = useCallback(async (eventId: string): Promise<void> => {
    const s = latest.current
    const bid = selectedGroupBot(s)
    if (bid === null || s.groups.selected === null) return
    const gid = s.groups.selected
    const pending = s.groups.timelines[groupKey(bid, gid)]?.pending.find((post) => post.eventId === eventId)
    if (pending === undefined) return
    send({ type: "groups", action: { type: "timeline", botId: bid, groupId: gid, action: { type: "post_retry", eventId } } })
    await submit(bid, gid, eventId, pending.text, pending.mentions, pending.files)
  }, [send, submit])
  const dismiss = useCallback((eventId: string): void => {
    const s = latest.current
    const bid = selectedGroupBot(s)
    const gid = s.groups.selected
    if (bid === null || gid === null) return
    const pending = s.groups.timelines[groupKey(bid, gid)]?.pending.find(post => post.eventId === eventId)
    if (pending?.status !== "failed") return
    for (const file of pending.files ?? []) void window.flybots.attachRemove(file.handle)
    send({ type: "groups", action: { type: "timeline", botId: bid, groupId: gid, action: { type: "post_drop", eventId } } })
  }, [send])

  const earlierBusy = useRef(new Set<string>())
  const loadEarlier = useCallback(async (): Promise<string | void> => {
    const s = latest.current
    const bid = selectedGroupBot(s)
    if (bid === null || s.groups.selected === null || earlierBusy.current.has(s.groups.selected)) return
    const gid = s.groups.selected
    const tl = s.groups.timelines[groupKey(bid, gid)]
    if (tl === undefined || tl.lowest === null || !timelineHasEarlier(tl)) return
    const before = tl.lowest
    earlierBusy.current.add(gid)
    try {
      const result = await window.flybots.groupHistory(bid, gid, { before, limit: GROUP_LIMITS.page })
      if (!result.ok) return result.error.message
      if (!result.value.events.some(event => event.seq < before)) return "This page contained no earlier messages. Check your connection and try again."
      send({ type: "groups", action: { type: "timeline", botId: bid, groupId: gid, action: { type: "history", events: result.value.events } } })
    } finally { earlierBusy.current.delete(gid) }
  }, [send])

  const create = useCallback(async (bid: string, input: { name: string; agents: AgentTarget[]; routing?: GroupRoutingView }): Promise<Outcome<GroupDetailView>> => {
    const result = await window.flybots.createGroup(bid, input)
    // A home may have created the room before adding its members or setting the facilitator failed.
    if (!result.ok) { void readListRef.current(); return result }
    send({ type: "groups", action: { type: "detail", botId: bid, detail: result.value } })
    send({ type: "select_group", botId: bid, groupId: result.value.groupId })
    void readListRef.current()
    return result
  }, [send])

  /** A change of one group (rename, routing, members): the detail it answers with is the new state. */
  const change = useCallback(async (call: (bid: string, gid: string) => Promise<{ ok: true; value: GroupDetailView } | { ok: false; error: IpcError }>): Promise<IpcError | null> => {
    const s = latest.current
    const bid = selectedGroupBot(s)
    if (bid === null || s.groups.selected === null) return { code: "not_found", message: "No group is open." }
    const result = await call(bid, s.groups.selected)
    if (!result.ok) return result.error
    send({ type: "groups", action: { type: "detail", botId: bid, detail: result.value } })
    return null
  }, [send])
  const rename = useCallback((name: string) => change((b, g) => window.flybots.updateGroup(b, g, { name })), [change])
  const setRouting = useCallback((routing: GroupRoutingView) => change((b, g) => window.flybots.updateGroup(b, g, { routing })), [change])
  /** An admin changes the group's file limits (the engine decides who may; its refusal is shown). */
  const setFiles = useCallback((files: GroupFilesPatch) => change((b, g) => window.flybots.updateGroup(b, g, { files })), [change])
  const setWaitSeconds = useCallback((waitSeconds: number) => change((b, g) => window.flybots.updateGroup(b, g, { waitSeconds })), [change])
  const addAgent = useCallback((agent: AgentTarget) => change((b, g) => window.flybots.addGroupAgents(b, g, [agent])), [change])
  const removeAgent = useCallback((agent: AgentTarget) => change((b, g) => window.flybots.removeGroupAgent(b, g, agent)), [change])
  /** Confirms or rejects an Agent's pin proposal; removes a pin. The answer is the group as it is now. */
  const decidePin = useCallback((pinId: string, decision: "confirm" | "reject") => change((b, g) => window.flybots.decideGroupPin(b, g, pinId, decision)), [change])
  const removePin = useCallback((pinId: string) => change((b, g) => window.flybots.removeGroupPin(b, g, pinId)), [change])
  const [deletions] = useState(() => new GroupDeletions())
  const deletion = useSyncExternalStore(deletions.subscribe, () => deletions.get(groupId))
  const deleteGroup = useCallback(async (gid: string): Promise<void> => {
    const s = latest.current
    const bid = selectedGroupBot(s)
    if (bid === null || s.groups.selected !== gid) return
    const detail = s.groups.details[groupKey(bid, gid)]
    if (detail === undefined || managementProblem(detail) !== null) return
    if (!await deletions.run(gid, () => window.flybots.deleteGroup(bid, gid))) return
    send({ type: "groups", action: { type: "forget", botId: bid, groupId: gid } })
    void readListRef.current()
  }, [deletions, send])
  /** Stop: ends what is running in the open group (any member may). The log then shows who stopped it; what Stop answered is returned for the words about a stop handed to an away home. */
  const stop = useCallback(async (): Promise<Outcome<GroupStopView>> => {
    const s = latest.current
    const bid = selectedGroupBot(s)
    if (bid === null || s.groups.selected === null) return { ok: false, error: { code: "not_found", message: "No group is open." } }
    return await window.flybots.stopGroup(bid, s.groups.selected)
  }, [])
  /** Takes back a post that waits for the home. */
  const withdraw = useCallback(async (eventId: string): Promise<void> => {
    const s = latest.current
    const bid = selectedGroupBot(s)
    if (bid === null || s.groups.selected === null) return
    const gid = s.groups.selected
    const result = await window.flybots.withdrawGroupPost(bid, gid, eventId)
    if (result.ok) {
      send({ type: "groups", action: { type: "timeline", botId: bid, groupId: gid, action: { type: "post_drop", eventId } } })
      send({ type: "groups", action: { type: "detail", botId: result.value.botId, detail: result.value } })
    } else send({ type: "groups", action: { type: "timeline", botId: bid, groupId: gid, action: { type: "post_note", eventId, error: result.error } } })
  }, [send])
  /** Moves the group's home to the machine `to`; takes it over when the home cannot be reached (the native confirmation is the main process's). */
  const place = useCallback((call: (gid: string) => Promise<{ ok: true; value: GroupDetailView } | { ok: false; error: IpcError }>) => async (): Promise<IpcError | null> => {
    const s = latest.current
    if (s.groups.selected === null) return { code: "not_found", message: "No group is open." }
    const result = await call(s.groups.selected)
    if (!result.ok) return result.error
    send({ type: "groups", action: { type: "detail", botId: result.value.botId, detail: result.value } })
    void readListRef.current()
    return null
  }, [send])
  const moveGroup = useCallback((to: string) => place((gid) => window.flybots.moveGroup(gid, to))(), [place])
  const takeOverGroup = useCallback((to: string) => place((gid) => window.flybots.takeOverGroup(gid, to))(), [place])

  return { onHint, readList, stop, setFiles, withdraw, moveGroup, takeOverGroup, post, retry, dismiss, loadEarlier, create, rename, setRouting, setWaitSeconds, addAgent, removeAgent, deleteGroup, deletion, decidePin, removePin }
}

export type GroupsApi = ReturnType<typeof useGroups>
