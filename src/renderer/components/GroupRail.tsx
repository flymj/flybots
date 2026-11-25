import type { BotView } from "../../shared/model.ts"
import { groupsAvailability } from "../state/new-group.ts"
import { unreadShown, type GroupsState } from "../state/groups.ts"

interface Props {
  bots: BotView[]
  selectedBotId: string | null
  lists: GroupsState["lists"]
  selectedGroupId: string | null
  onSelect(botId: string, groupId: string): void
  onNew(bot: BotView): void
}

/** "12", "99+": a count that fits the rail. */
export const countLabel = (n: number): string => (n > 99 ? "99+" : String(n))

/**
 * The Groups section of the rail, under Agents: the groups of every engine that has group chat, each with its unread count, and the + that
 * opens New group for the selected engine (disabled, with the reason, where that engine cannot do groups).
 */
export function GroupRail({ bots, selectedBotId, lists, selectedGroupId, onSelect, onNew }: Props) {
  const selectedBot = bots.find((bot) => bot.id === selectedBotId)
  const host = selectedBot?.kind === "voxloom" ? selectedBot : bots.find((bot) => bot.kind === "voxloom") ?? null
  const availability = groupsAvailability(host)
  const listed = bots.filter((bot) => bot.kind === "voxloom" && bot.capabilities?.groups === true)
  const failed = listed.flatMap((bot) => { const list = lists[bot.id]; return list?.status === "failed" && list.error !== null ? [{ bot, message: list.error.message }] : [] })
  const empty = availability.kind === "enabled" && listed.every((bot) => lists[bot.id]?.status === "ok" && lists[bot.id]!.rows.length === 0)
  return (
    <section className="rail rail-groups" aria-label="Groups">
      <div className="rail-heading">
        <span>Groups</span>
        <button type="button" className="rail-add" aria-label="New group" disabled={availability.kind !== "enabled"} title={availability.kind === "disabled" ? availability.reason : "New group"} onClick={() => { if (host !== null) onNew(host) }}>+</button>
      </div>
      {availability.kind === "disabled" && <p className="note quiet" role="status">{availability.reason}</p>}
      <ul className="agents group-list">
        {listed.flatMap((bot) => (lists[bot.id]?.rows ?? []).map((row) => {
          const selected = bot.id === selectedBotId && row.groupId === selectedGroupId
          const unread = selected ? 0 : unreadShown(row, selectedGroupId)
          return (
            <li key={`${bot.id}/${row.groupId}`} className="agent-line">
              <button className={`row group-row ${selected ? "selected" : ""}`} aria-current={selected || undefined} title={row.lastMessage?.text === undefined || row.lastMessage.text === "" ? row.name : row.lastMessage.text} onClick={() => onSelect(bot.id, row.groupId)}>
                <span className="group-glyph" aria-hidden="true">#</span>
                <span className="agent-name">{row.name}</span>
                {bot.server && <span className="chip">{bot.name}</span>}
                {unread > 0 && <span className="badge group-unread" aria-label={`${unread} unread`}>{countLabel(unread)}</span>}
              </button>
            </li>
          )
        }))}
      </ul>
      {failed.map(({ bot, message }) => <p key={bot.id} className="note warn" role="alert">{message}</p>)}
      {empty && <p className="note quiet">No groups yet. Press + to start one with your Agents.</p>}
    </section>
  )
}
