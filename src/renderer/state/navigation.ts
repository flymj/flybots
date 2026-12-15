import { THIS_COMPUTER } from "../../shared/groups.ts"
import { isTopicThread } from "../../shared/agent-thread.ts"
import type { AgentView, BotView } from "../../shared/model.ts"
import type { AppState, ConversationRow, View } from "./app-state.ts"
import { unreadShown } from "./groups.ts"

const pages = [
  { view: "chat", label: "Chat", icon: "message" },
  { view: "changes", label: "Changes", icon: "inbox" },
  { view: "models", label: "Models", icon: "layers" },
  { view: "extensions", label: "Skills & MCP", icon: "puzzle" },
  { view: "contacts", label: "联系人", icon: "users" },
  { view: "network", label: "Network", icon: "network" },
  { view: "settings", label: "Settings", icon: "settings" },
] as const

/** The switcher and the navigation menu offer the same pages for this backend. */
export const navigationPages = (selected: BotView | null) => pages.filter(({ view }) =>
  selected?.kind === "voxloom" || view === "chat" || view === "contacts" || view === "network" || view === "settings")

/** Direct peers have a row even before their first connection. Other rows are catalog Agents. */
export function agentRows(bots: BotView[], groups: AppState["railGroups"]) {
  return bots.flatMap(bot => {
    const agents = groups[bot.id]?.agents ?? []
    return bot.kind === "a2a"
      ? [{ bot, agent: agents[0], key: JSON.stringify([bot.id]) }]
      : agents.map(agent => ({ bot, agent, key: JSON.stringify([bot.id, agent.ref]) }))
  })
}

export type Destination =
  | { kind: "agent"; botId: string; ref: string | undefined }
  | { kind: "group"; botId: string; groupId: string }
  | { kind: "earlier"; id: string }
  | { kind: "page"; view: View | "settings" }

export interface JumpItem {
  key: string
  label: string
  detail: string
  icon: typeof pages[number]["icon"] | "users" | "monitor" | "cloud"
  target: Destination
  unread?: boolean
  draft?: boolean
  disabled?: string
}

export interface JumpSource {
  bots: BotView[]
  agents: AppState["railGroups"]
  groups: AppState["groups"]["list"]["rows"]
  selectedGroup: string | null
  unread: AppState["unreadByBot"]
  earlier: ConversationRow[]
  pages: ReturnType<typeof navigationPages>
  agentDraft(botId: string, agent: AgentView): boolean
  groupDraft(groupId: string): boolean
}

/** Only labels already available to the rail. Never fetch history or index message or draft bodies. */
export function jumpItems(source: JumpSource): JumpItem[] {
  const items: JumpItem[] = []
  for (const { bot, agent, key } of agentRows(source.bots, source.agents)) {
    const direct = bot.kind === "a2a"
    const external = direct || agent?.kind === "a2a"
    const location = bot.server ? bot.name : bot.kind === "voxloom" ? THIS_COMPUTER : null
    const kind = external ? "A2A" : bot.kind === "acp" ? "ACP" : "Agent"
    items.push({
      key, label: direct ? bot.name : agent?.name ?? bot.name,
      detail: [kind, location, agent?.ownerLabel].filter(Boolean).join(" · "),
      icon: external || bot.server ? "cloud" : "monitor",
      target: { kind: "agent", botId: bot.id, ref: agent?.ref },
      unread: agent !== undefined && source.unread[bot.id]?.includes(agent.ref) === true,
      draft: agent !== undefined && source.agentDraft(bot.id, agent),
      ...(!direct && agent && !agent.callable ? { disabled: agent.callableReason ?? "Unavailable" } : {}),
    })
  }
  for (const row of source.groups) {
    items.push({
      key: "group:" + row.groupId, label: row.name, icon: "users",
      detail: ["Group", row.place.homeName, row.place.away ? "Away" : ""].filter(Boolean).join(" · "),
      target: { kind: "group", botId: row.botId, groupId: row.groupId },
      unread: unreadShown(row, source.selectedGroup) > 0,
      draft: source.groupDraft(row.groupId),
    })
  }
  for (const { view, label, icon } of source.pages) {
    items.push({ key: "page:" + view, label, detail: view === "contacts" ? "Contacts · 名片" : view === "network" ? "连接与分享 · A2A" : "Navigation", icon, target: { kind: "page", view } })
  }
  for (const row of source.earlier) {
    if (row.draft) continue
    items.push({ key: "earlier:" + row.id, label: row.title, detail: isTopicThread(row.id) ? "Topic" : "Earlier conversation · Read only", icon: "message", target: { kind: "earlier", id: row.id } })
  }
  return items
}

const normalize = (text: string) => text.normalize("NFKC").toLowerCase()

/** Match tokens across labels and machine names. Exact names take priority over substring matches. */
export function matchingItems(items: JumpItem[], query: string): JumpItem[] {
  const term = normalize(query).trim()
  const parts = term.split(/\s+/u)
  const matches = items.flatMap(item => {
    const label = normalize(item.label)
    const words = [label, normalize(item.detail), item.unread ? "unread" : "", item.draft ? "draft" : ""].join(" ")
    if (!parts.every(word => words.includes(word))) return []
    const rank = term === "" ? (item.unread || item.draft ? 0 : 1)
      : label === term ? 0 : label.startsWith(term) ? 1 : 2
    return [{ item, rank }]
  })
  return matches.sort((a, b) => a.rank - b.rank).map(match => match.item)
}
