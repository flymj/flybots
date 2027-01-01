import { agentPollMs } from "../state/account-refresh.ts"
import { Fragment, useEffect, useId, useRef, useState, type PointerEvent } from "react"
import { engineReady, type AgentView, type AppStatus, type BotView } from "../../shared/model.ts"
import type { AppState } from "../state/app-state.ts"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import { isQoderApiHost } from "../../shared/agent-url.ts"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { AgentActions } from "./AgentActions.tsx"
import { agentRows } from "../state/navigation.ts"
import { newAgentAvailability } from "../state/new-agent.ts"
import { startFromAgent } from "../state/new-group.ts"
import { RailHeading, useRailFold } from "./RailHeading.tsx"

interface Props {
  linked?: {
    contacts: Array<import("../../../vendor/pm-link/contracts.ts").Contact & { hostname?: string }>
    selected: string | null
    open(id: string): void
    hasDraft(id: string): boolean
    remove?(id: string): void
  }
  bots: BotView[]
  selectedBotId: string | null
  groups: AppState["railGroups"]
  selectedRef: string | null
  status: AppStatus | null
  onSelectBot(id: string): void
  onReadGroup(id: string, reportFailure?: boolean): Promise<void>
  onReadThreads?(id: string): Promise<void>
  onSelect(id: string, ref: string): void
  /** Agent bundles (VoxLoom only): export an Agent you own, import a file as a new Agent. */
  onExport(agent: AgentView): void
  onPublish(agent: AgentView): void
  sharing: { message: string; error: boolean } | null
  onImport(bot: BotView): void
  /** New Agent (VoxLoom only, gated by the server's capabilities): the small + on the bot's row. */
  onNewAgent(bot: BotView): void
  unreadByBot?: AppState["unreadByBot"]
  hasDraft?(botId: string, agent: AgentView): boolean
  /** The selected backend can still manage its Agents while the active chat is a group. */
  showSelection?: boolean
  /** "New group with this Agent…" in the Agent's actions menu (opens New group with it picked). */
  onNewGroup?(bot: BotView, agent: AgentView): void
  /** "Delete Agent…" in the Agent's actions menu (opens the 2-step confirmation dialog). */
  onDelete?(bot: BotView, agent: AgentView | undefined): void
}

function LoadGroup({ id, read, everyMs }: { id: string; read: Props["onReadGroup"]; everyMs: number }) {
  useEffect(() => {
    void read(id, true)
    const refresh = () => { if (!document.hidden) void read(id) }
    const timer = setInterval(refresh, everyMs)
    window.addEventListener("focus", refresh)
    return () => { clearInterval(timer); window.removeEventListener("focus", refresh) }
  }, [id, read, everyMs])
  return null
}

const ORDER_KEY = "flybots.agent-rail-order"

/** The "New group with this Agent…" entry of an Agent's menu; nothing for an Agent that is not a VoxLoom one. */
function newGroupEntry(start: ReturnType<typeof startFromAgent>, onOpen: () => void) {
  return start === null ? undefined : { disabled: start.availability.kind === "disabled" ? start.availability.reason : null, onOpen }
}

function readOrder(): string[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(ORDER_KEY) ?? "null")
    return Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string") : []
  } catch { return [] }
}

export function BotRail({ linked, bots, selectedBotId, groups, selectedRef, status, onSelectBot, onReadGroup, onReadThreads, onSelect, onExport, onImport, onNewAgent, onPublish, sharing, unreadByBot, hasDraft, showSelection = true, onNewGroup, onDelete }: Props) {
  const [collapsed, toggleFold] = useRailFold("agents")
  const listId = useId()
  const [order, setOrder] = useState(readOrder)
  const [orderError, setOrderError] = useState(false)
  const [preview, setPreview] = useState<{ key: string; target: string } | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const drag = useRef<{ key: string; pointerId: number; start: number; active: boolean } | null>(null)
  const cleanupDrag = useRef<(() => void) | null>(null)
  const suppressClick = useRef(false)
  const selectedBot = bots.find(bot => bot.id === selectedBotId)
  const host = selectedBot?.kind === "voxloom" ? selectedBot : bots.find(bot => bot.id === "voxloom")
  const availability = newAgentAvailability(host ?? null)
  const rank = new Map(order.map((key, index) => [key, index]))
  const rows = agentRows(bots, groups).sort((a, b) => (rank.get(a.key) ?? order.length) - (rank.get(b.key) ?? order.length))

  function move(key: string, target: string) {
    const current = rows.map(row => row.key)
    const from = current.indexOf(key)
    const to = current.indexOf(target)
    if (from < 0 || to < 0 || from === to) return
    current.splice(from, 1)
    current.splice(to, 0, key)
    const visible = new Set(current)
    const all = [...new Set([...order, ...rows.map(row => row.key)])]
    let position = 0
    const updated = all.map(key => visible.has(key) ? current[position++]! : key)
    setOrder(updated)
    try {
      window.localStorage.setItem(ORDER_KEY, JSON.stringify(updated))
      setOrderError(false)
    } catch { setOrderError(true) }
  }

  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const moveRef = useRef(move)
  moveRef.current = move

  useEffect(() => () => { cleanupDrag.current?.() }, [])

  function destinationKey(clientY: number, draggedKey: string): string | undefined {
    const list = listRef.current
    if (!list) return undefined
    const items = list.querySelectorAll<HTMLElement>("[data-agent-key]")
    let destination = 0
    for (const item of items) {
      if (item.dataset.agentKey === draggedKey) continue
      const rect = item.getBoundingClientRect()
      if (clientY < rect.top + rect.height / 2) break
      destination += 1
    }
    return rowsRef.current[destination]?.key
  }

  function startDrag(event: PointerEvent<HTMLUListElement>) {
    if (event.button !== 0 || !event.isPrimary) return
    suppressClick.current = false
    const handle = (event.target as HTMLElement).closest<HTMLButtonElement>(".agent-more[data-reorder]")
    const key = handle?.closest<HTMLElement>("[data-agent-key]")?.dataset.agentKey
    if (!handle || key === undefined) return
    cleanupDrag.current?.()
    const gesture = { key, pointerId: event.pointerId, start: event.clientY, active: false }
    drag.current = gesture

    const list = event.currentTarget
    let y = gesture.start
    let frame = 0
    const updateDrop = () => {
      const target = destinationKey(y, gesture.key)
      if (target !== undefined) setPreview(previous => previous?.target === target && previous.key === gesture.key ? previous : { key: gesture.key, target })
    }
    const scroll = () => {
      frame = 0
      const { top, bottom, height } = list.getBoundingClientRect()
      const edge = Math.min(36, height / 3)
      const delta = y < top + edge ? y - top - edge : Math.max(0, y - bottom + edge)
      const before = list.scrollTop
      list.scrollTop += Math.max(-14, Math.min(14, delta / 3))
      if (list.scrollTop === before) return
      updateDrop()
      frame = requestAnimationFrame(scroll)
    }

    // Track via window listeners instead of eager setPointerCapture on pointerdown so plain clicks on ⋯ are never disrupted on X11/Linux.
    const onMove = (moveEvent: globalThis.PointerEvent) => {
      if (drag.current !== gesture || moveEvent.pointerId !== gesture.pointerId) return
      if (!gesture.active && Math.abs(moveEvent.clientY - gesture.start) < 5) return
      gesture.active = true
      y = moveEvent.clientY
      updateDrop()
      if (!frame) frame = requestAnimationFrame(scroll)
    }
    const stop = () => {
      cancelAnimationFrame(frame)
      window.removeEventListener("blur", stop)
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onCancel)
      cleanupDrag.current = null
      if (drag.current === gesture) drag.current = null
      setPreview(null)
    }
    const onUp = (upEvent: globalThis.PointerEvent) => {
      if (drag.current !== gesture || upEvent.pointerId !== gesture.pointerId) return
      if (!gesture.active && Math.abs(upEvent.clientY - gesture.start) >= 5) gesture.active = true
      const wasActive = gesture.active
      const target = wasActive ? destinationKey(upEvent.clientY, gesture.key) : undefined
      stop()
      if (wasActive) {
        if (target !== undefined) moveRef.current(gesture.key, target)
        suppressClick.current = true
        setTimeout(() => { suppressClick.current = false }, 0)
      }
    }
    const onCancel = (cancelEvent: globalThis.PointerEvent) => {
      if (drag.current !== gesture || cancelEvent.pointerId !== gesture.pointerId) return
      stop()
    }
    window.addEventListener("blur", stop)
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onCancel)
    cleanupDrag.current = stop
  }

  // What a folded list hides: any row with new activity (the dot each row would show).
  const unreadOf = (bot: BotView, agent: AgentView | undefined) => agent !== undefined && unreadByBot?.[bot.id]?.includes(agent.ref) === true
  const hiddenUnread = rows.some(({ bot, agent }) => unreadOf(bot, agent))
  const draggedIndex = rows.findIndex(row => row.key === preview?.key)
  return <section className="rail rail-agents" aria-label="Agents">
    <RailHeading label="Agents" listId={listId} collapsed={collapsed} onToggle={toggleFold} count={rows.length + (linked?.contacts.length ?? 0)}
      hint={hiddenUnread && <span className="unread-dot" aria-label="有新动态" />}>
      {host && <div>
        <button type="button" className="rail-import" onClick={() => onImport(host)}>导入…</button>
        <button type="button" className="rail-add" aria-label="新建 Agent" disabled={availability.kind !== "enabled"}
          title={availability.kind === "disabled" ? availability.reason : "新建 Agent"} onClick={() => onNewAgent(host)}>+</button>
      </div>}
    </RailHeading>
    <ul id={listId} ref={listRef} className="agents" onPointerDown={startDrag}
      onClickCapture={event => {
        if (!suppressClick.current || event.detail === 0) return
        suppressClick.current = false
        event.preventDefault()
        event.stopPropagation()
      }}>
      {(collapsed ? [] : rows).map(({ bot, agent, key }, index) => {
        const selected = showSelection && bot.id === selectedBotId
        const unreadDot = unreadOf(bot, agent) &&
          <span className="unread-dot" aria-label="有新动态" />
        const standalone = bot.kind === "a2a"
        const name = standalone ? bot.name : agent?.name ?? bot.name
        const external = standalone || agent?.kind === "a2a"
        const qoder = external && isQoderApiHost(standalone ? bot.host : agent?.a2aSummary?.host)
        const originLabel = qoder ? "Qoder Cloud Agent via A2A" : "A2A Agent"
        const avatar = external
          ? <span className={`rail-origin-avatar ${qoder ? "qoder" : "a2a"}`} role="img" aria-label={originLabel} title={originLabel}>{qoder ? "Q" : "A"}</span>
          : <AgentAvatar icon={builtinAgentIcon(agent?.icon, agent?.ref ?? bot.id)} />
        const draft = agent && hasDraft?.(bot.id, agent) && <span className="draft-mark" title="有没发出的草稿">草稿</span>
        const canManage = bot.id === selectedBotId && agent?.owned && agent.kind !== "a2a" && !standalone
        const drop = draggedIndex >= 0 && preview?.target === key && draggedIndex !== index
          ? (index < draggedIndex ? "before" : "after") : undefined
        const canDelete = onDelete !== undefined && (
          bot.kind === "acp"
          || bot.kind === "a2a"
          || (bot.kind === "voxloom" && agent !== undefined && (agent.kind === "a2a" || (agent.owned && bot.capabilities?.changes === true)))
        )
        return <li key={key} className="agent-line" data-agent-key={key}
          data-dragging={preview?.key === key || undefined} data-drop={drop}>
          {standalone ? <button className={`row agent ${selected ? "selected" : ""}`} aria-current={selected || undefined}
              title={bot.problem ?? bot.host} onClick={() => agent ? onSelect(bot.id, agent.ref) : onSelectBot(bot.id)}>
              {avatar}
              <span className="agent-name">{name}</span>
              {draft}
              {unreadDot}
            </button> : agent ? <button className={`row agent ${selected && agent.ref === selectedRef ? "selected" : ""}`}
              aria-current={selected && agent.ref === selectedRef || undefined} disabled={!agent.callable}
              title={agent.callable ? (bot.server ?? agent.name) : agent.callableReason} onClick={() => onSelect(bot.id, agent.ref)}>
              {avatar}
              <span className="agent-name">{name}</span>
              {bot.server && <span className="chip agent-server" title={`On ${bot.name}`}>{bot.name}</span>}
              {bot.id === "voxloom" && status?.accountBackup?.copies.some(copy => copy.copy && copy.here === agent.agentId) && <span className="chip agent-server is-copy" title="账号里这个 Agent 在这台电脑上的备份，服务器连不上时可以用">本机备份</span>}
              {bot.id === "voxloom" && status?.mergedAgents?.includes(agent.agentId) && <span className="chip agent-server" title="账号里已经有它的一份，这是这台电脑上的原件">已并入账号</span>}
              {draft}
              {unreadDot}
              {!agent.owned && agent.ownerLabel && <span className="agent-owner muted">{agent.ownerLabel}</span>}
            </button> : bot.kind === "acp" ? <button className={`row agent ${selected ? "selected" : ""}`} aria-current={selected || undefined}
              title={bot.problem ?? bot.host} onClick={() => onSelectBot(bot.id)}>
              {avatar}
              <span className="agent-name">{name}</span>
              {unreadDot}
            </button> : null}
          <AgentActions name={name} newGroup={onNewGroup === undefined || agent === undefined ? undefined : newGroupEntry(startFromAgent(bots, bot, agent), () => onNewGroup(bot, agent))}
            onMoveUp={index > 0 ? () => move(key, rows[index - 1]!.key) : undefined}
            onMoveDown={index < rows.length - 1 ? () => move(key, rows[index + 1]!.key) : undefined}
            onExport={canManage && bot.capabilities?.bundles ? () => onExport(agent) : undefined}
            onShare={canManage && agent.callable && !bot.server ? () => onPublish(agent) : undefined}
            onDelete={canDelete ? () => onDelete!(bot, agent) : undefined} />
        </li>
      })}
      {!collapsed && linked?.contacts.map(c => {
        const selected = linked.selected === c.id
        const isHub = c.id.startsWith("hub:")
        const hostLabel = c.hostname?.trim() || ""
        const originLabel = isHub ? (hostLabel ? `来自 ${hostLabel}` : "跨设备 Agent") : "A2A Agent"
        return <li key={`pm:${c.id}`} className="agent-line">
          <button className={`row agent ${selected ? "selected" : ""}`} aria-current={selected || undefined}
            title={hostLabel ? `${c.name} · 来自 ${hostLabel}` : `${c.name} · ${c.fingerprint.slice(0, 12)}`} onClick={() => linked.open(c.id)}>
            <span className="rail-origin-avatar a2a" role="img" aria-label={originLabel} title={originLabel}>{isHub ? "H" : "A"}</span>
            <span className="agent-name">{c.name}</span>
            {hostLabel && <span className="chip agent-server" title={`来自 ${hostLabel}`}>{hostLabel}</span>}
            {c.state === "pending" && <span className="chip agent-server">待批准</span>}
            {linked.hasDraft(c.id) && <span className="draft-mark">草稿</span>}
          </button>
          {linked.remove && !isHub && <AgentActions name={c.name} onDelete={() => linked.remove!(c.id)} />}
        </li>
      })}
      {bots.map(bot => {
        const selected = bot.id === selectedBotId
        const group = groups[bot.id]
        if (bot.kind === "a2a" && !selected) return null
        const poll = bot.kind !== "a2a" && !selected && engineReady(status, bot.id)
        return <Fragment key={bot.id}>
          {poll && <LoadGroup id={bot.id} read={onReadGroup} everyMs={agentPollMs(bot.capabilities)} />}
          {poll && bot.capabilities?.conversations === true && (group?.agents.length ?? 0) > 0 && onReadThreads &&
            <LoadGroup id={bot.id} read={onReadThreads} everyMs={agentPollMs(bot.capabilities)} />}
          {(bot.problem || group?.error) && <li className="note warn">{bot.kind === "a2a" ? group?.error?.message ?? bot.problem : bot.problem ?? group?.error?.message}
            {group?.error && <button type="button" className="quiet" onClick={() => { void onReadGroup(bot.id, true) }}>刷新</button>}
          </li>}
          {!collapsed && bot.kind !== "a2a" && group && !group.agents.length && !group.error && !bot.problem && <li className="note">
            {bot.server ? <button onClick={() => onSelectBot(bot.id)}>{bot.name} · 还没有 Agent</button> : "还没有 Agent。"}
          </li>}
        </Fragment>
      })}
    </ul>
    {orderError && <p className="note warn" role="status">Agent 的顺序没有保存成功，再移动一次试试。</p>}
    {selectedBot?.kind === "voxloom" && sharing && <p className={`note ${sharing.error ? "warn" : ""}`} role="status">{sharing.message}</p>}
  </section>
}
