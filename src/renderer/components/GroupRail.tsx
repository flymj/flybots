import { useId, useState } from "react"
import { Icon } from "../../shared/Icon.tsx"
import { RailHeading, useRailFold } from "./RailHeading.tsx"
import { engineWords } from "../../shared/engine-words.ts"
import { NO_PEOPLE_ENGINE } from "../../shared/group-people.ts"
import { THIS_COMPUTER } from "../../shared/groups.ts"
import type { BotView } from "../../shared/model.ts"
import { groupsAvailable } from "../state/new-group.ts"
import { unreadShown, type GroupListState } from "../state/groups.ts"

interface Props {
  bots: BotView[]
  /** The groups of the person: one row each across every engine. Not the selected bot's: choosing a bot does not change this section. */
  list: GroupListState
  selectedGroupId: string | null
  onSelect(botId: string, groupId: string): void
  onNew(): void
  /** "Join with an invitation…" (groups with other people). */
  onJoin?(): void
  onRetry?(): Promise<void>
  hasDraft?(groupId: string): boolean
  /** Replies of your Agents held for you, by group id (a badge on a group that is not open). */
  held?: Readonly<Record<string, number>>
}

/** "12", "99+": a count that fits the rail. */
export const countLabel = (n: number): string => (n > 99 ? "99+" : String(n))

/**
 * The Groups section of the rail, under Agents: the person's groups (one row each, whichever engine they live on), each with its unread
 * count and, for a group that lives on a server, the machine; and the + that opens New group (disabled, with the reason, where no engine can do groups).
 */
export function GroupRail({ bots, list, selectedGroupId, onSelect, onNew, onJoin, onRetry, hasDraft, held = {} }: Props) {
  const availability = groupsAvailable(bots)
  const [retrying, setRetrying] = useState(false)
  const [menu, setMenu] = useState(false)
  const joinable = bots.some((bot) => bot.capabilities?.groupInvitations === true)
  const empty = availability.kind === "enabled" && list.status === "ok" && list.rows.length === 0
  const [collapsed, toggleFold] = useRailFold("groups")
  const listId = useId()
  // What a folded list hides: the unread of the rows that are not open, and whether any holds a drafted reply.
  const hiddenUnread = list.rows.reduce((sum, row) => sum + (row.groupId === selectedGroupId ? 0 : unreadShown(row, selectedGroupId)), 0)
  const hiddenDraft = list.rows.some((row) => row.groupId !== selectedGroupId && (held[row.groupId] ?? 0) > 0)
  return (
    <section className="rail rail-groups" aria-label="Groups">
      <RailHeading label="Groups" listId={listId} collapsed={collapsed} onToggle={toggleFold} count={list.rows.length} hint={<>
        {hiddenDraft && <span className="badge group-draft-badge" title="A reply of your Agent is waiting for your approval">draft</span>}
        {hiddenUnread > 0 && <span className="badge group-unread" aria-label={`${hiddenUnread} unread`}>{countLabel(hiddenUnread)}</span>}
      </>}>
        <button type="button" className="rail-add" aria-label="New group" disabled={availability.kind !== "enabled"} title={availability.kind === "disabled" ? availability.reason : "New group"} aria-haspopup={onJoin === undefined ? undefined : "menu"} aria-expanded={onJoin === undefined ? undefined : menu} onClick={() => { if (onJoin === undefined) onNew(); else setMenu(!menu) }}>+</button>
      </RailHeading>
      {menu && onJoin !== undefined && (
        <div className="rail-menu" role="menu" aria-label="Groups" onKeyDown={(event) => { if (event.key === "Escape") setMenu(false) }}>
          <button type="button" role="menuitem" onClick={() => { setMenu(false); onNew() }}>New group…</button>
          <button type="button" role="menuitem" disabled={!joinable} title={joinable ? undefined : engineWords(NO_PEOPLE_ENGINE)} onClick={() => { setMenu(false); onJoin() }}>Join with an invitation…</button>
          {!joinable && <p className="muted rail-menu-note">{engineWords(NO_PEOPLE_ENGINE)}</p>}
        </div>
      )}
      {availability.kind === "disabled" && <p className="note quiet" role="status">{availability.reason}</p>}
      <ul id={listId} className="agents group-list">
        {(collapsed ? [] : list.rows).map((row) => {
          const selected = row.groupId === selectedGroupId
          const unread = selected ? 0 : unreadShown(row, selectedGroupId)
          const machine = row.place.homeName !== null && row.place.homeName !== THIS_COMPUTER ? row.place.homeName : null
          return (
            <li key={row.groupId} className="agent-line">
              <button className={`row group-row ${selected ? "selected" : ""}`} aria-current={selected || undefined} title={row.place.away ? `${row.place.homeName ?? "Its home"} is away. ${row.place.reason ?? ""}`.trim() : row.lastMessage?.text === undefined || row.lastMessage.text === "" ? row.name : row.lastMessage.text} onClick={() => onSelect(row.botId, row.groupId)}>
                <span className="group-glyph" aria-hidden="true"><Icon name="users" size={16} /></span>
                <span className="agent-name">{row.name}</span>
                {machine !== null && <span className="chip group-machine">{machine}</span>}
                {row.place.away && <span className="chip group-away" aria-label="home is away">away</span>}
                {hasDraft?.(row.groupId) && <span className="draft-mark" title="Your unsent message">Draft</span>}
                {!selected && (held[row.groupId] ?? 0) > 0 && <span className="badge group-draft-badge" aria-label={`${held[row.groupId]} drafted ${held[row.groupId] === 1 ? "reply" : "replies"} waiting for you`} title="A reply of your Agent is waiting for your approval">draft</span>}
                {unread > 0 && <span className="badge group-unread" aria-label={`${unread} unread`}>{countLabel(unread)}</span>}
              </button>
            </li>
          )
        })}
      </ul>
      {list.status === "failed" && list.error !== null && <p className="note warn" role="alert">
        {list.error.message}
        {onRetry && <button className="quiet" type="button" disabled={retrying} onClick={() => {
          setRetrying(true)
          void onRetry().finally(() => setRetrying(false))
        }}>{retrying ? "Refreshing…" : "Refresh groups"}</button>}
      </p>}
      {empty && !collapsed && <p className="note quiet">No groups yet. Press + to start one with your Agents.</p>}
    </section>
  )
}
