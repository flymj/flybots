// The one number the app icon shows, from the same facts the rails draw: Agents with an unread dot (BotRail), unread posts of
// groups that are not open (GroupRail), and groups with a drafted reply held for the person (GroupRail's "draft" badge).
import type { GroupSummaryView } from "../../shared/groups.ts"
import { unreadShown } from "./groups.ts"

export interface UnreadFacts {
  unreadByBot: Readonly<Record<string, readonly string[]>>
  groups: readonly GroupSummaryView[]
  selectedGroupId: string | null
  /** Held drafts by group id. */
  held: Readonly<Record<string, number>>
  /** Pending Digital Twin reply drafts waiting for owner confirmation. */
  pendingTwinDrafts?: number
}

export function unreadTotal({ unreadByBot, groups, selectedGroupId, held, pendingTwinDrafts = 0 }: UnreadFacts): number {
  let total = Math.max(0, pendingTwinDrafts)
  for (const refs of Object.values(unreadByBot)) total += new Set(refs).size
  for (const row of groups) {
    total += unreadShown(row, selectedGroupId)
    // The draft badge is not drawn on the open group.
    if (row.groupId !== selectedGroupId && (held[row.groupId] ?? 0) > 0) total += 1
  }
  return total
}
