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
}

/** "12", "99+": a count that fits the rail. */
export const countLabel = (n: number): string => (n > 99 ? "99+" : String(n))

/**
 * The Groups section of the rail, under Agents: the person's groups (one row each, whichever engine they live on), each with its unread
 * count and, for a group that lives on a server, the machine; and the + that opens New group (disabled, with the reason, where no engine can do groups).
 */
export function GroupRail({ bots, list, selectedGroupId, onSelect, onNew }: Props) {
  const availability = groupsAvailable(bots)
  const empty = availability.kind === "enabled" && list.status === "ok" && list.rows.length === 0
  return (
    <section className="rail rail-groups" aria-label="Groups">
      <div className="rail-heading">
        <span>Groups</span>
        <button type="button" className="rail-add" aria-label="New group" disabled={availability.kind !== "enabled"} title={availability.kind === "disabled" ? availability.reason : "New group"} onClick={onNew}>+</button>
      </div>
      {availability.kind === "disabled" && <p className="note quiet" role="status">{availability.reason}</p>}
      <ul className="agents group-list">
        {list.rows.map((row) => {
          const selected = row.groupId === selectedGroupId
          const unread = selected ? 0 : unreadShown(row, selectedGroupId)
          const machine = row.place.homeName !== null && row.place.homeName !== THIS_COMPUTER ? row.place.homeName : null
          return (
            <li key={row.groupId} className="agent-line">
              <button className={`row group-row ${selected ? "selected" : ""}`} aria-current={selected || undefined} title={row.place.away ? `${row.place.homeName ?? "Its home"} is away. ${row.place.reason ?? ""}`.trim() : row.lastMessage?.text === undefined || row.lastMessage.text === "" ? row.name : row.lastMessage.text} onClick={() => onSelect(row.botId, row.groupId)}>
                <span className="group-glyph" aria-hidden="true">#</span>
                <span className="agent-name">{row.name}</span>
                {machine !== null && <span className="chip group-machine">{machine}</span>}
                {row.place.away && <span className="chip group-away" aria-label="home is away">away</span>}
                {unread > 0 && <span className="badge group-unread" aria-label={`${unread} unread`}>{countLabel(unread)}</span>}
              </button>
            </li>
          )
        })}
      </ul>
      {list.status === "failed" && list.error !== null && <p className="note warn" role="alert">{list.error.message}</p>}
      {empty && <p className="note quiet">No groups yet. Press + to start one with your Agents.</p>}
    </section>
  )
}
