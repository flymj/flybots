import { THIS_COMPUTER } from "../../shared/groups.ts"
import { isTopicThread } from "../../shared/agent-thread.ts"
import type { AgentView, BotView } from "../../shared/model.ts"
import type { AppState, ConversationRow, View } from "./app-state.ts"
import { unreadShown } from "./groups.ts"

/** The settings pages Flybots itself owns. Models, tools, computers and sharing are views of their own, listed in the same menu. */
export type SettingsTab = "general" | "input" | "engine"

type PageIcon = "message" | "users" | "inbox" | "settings" | "keyboard" | "layers" | "puzzle" | "monitor" | "network" | "engine" | "cloud"

interface Page {
  view: View | "settings"
  tab?: SettingsTab
  label: string
  /** Other words people look for in the switcher. */
  detail: string
  icon: PageIcon
  /** The heading it stands under in the settings menu; none for the pages of the main sidebar. */
  group?: string
}

/** Every page has one name and one place: the main sidebar (no group) or the settings menu. */
const pages: readonly Page[] = [
  { view: "chat", label: "会话", detail: "Chat", icon: "message" },
  { view: "contacts", label: "联系人", detail: "Contacts · 名片", icon: "users" },
  { view: "changes", label: "待确认", detail: "Changes · 审批", icon: "inbox" },
  { view: "settings", tab: "general", label: "通用", detail: "设置 · General · 外观 · 更新 · 隐私 · 授权 · 自动批准 · Access", icon: "settings", group: "应用" },
  { view: "settings", tab: "input", label: "输入与快捷键", detail: "设置 · Input · 输入法", icon: "keyboard", group: "应用" },
  { view: "models", label: "模型", detail: "设置 · Models", icon: "layers", group: "Agent" },
  { view: "extensions", label: "技能与工具", detail: "设置 · Skills & MCP", icon: "puzzle", group: "Agent" },
  { view: "computers", label: "我的电脑", detail: "设置 · Computers · 账号", icon: "monitor", group: "设备与连接" },
  { view: "network", label: "分享与网络", detail: "设置 · Network · 连接与分享 · A2A", icon: "network", group: "设备与连接" },
  { view: "settings", tab: "engine", label: "引擎与备份", detail: "设置 · Engine · VoxLoom", icon: "engine", group: "高级" },
]

/** The engines whose models and tools can be set. */
export const enginesOf = (bots: readonly BotView[]): BotView[] => bots.filter((bot) => bot.kind === "voxloom")

/**
 * The engine the settings pages are about: the one picked there, else the selected Agent's own, else this computer's. Settings do not
 * depend on which conversation is open: with an outside Agent selected there is still an engine with models.
 */
export function settingsEngine(bots: readonly BotView[], selected: BotView | null, picked: string | null = null): BotView | null {
  const engines = enginesOf(bots)
  return engines.find((bot) => bot.id === picked) ?? (selected?.kind === "voxloom" ? selected : engines.find((bot) => bot.id === "voxloom") ?? engines[0] ?? null)
}

/** The switcher and the menus offer the same pages. Changes belong to the selected bot; models and tools to the engine settings are about. */
export const navigationPages = (selected: BotView | null, engine: BotView | null = selected) => pages.filter(({ view }) =>
  view === "changes" ? selected?.kind === "voxloom" : view === "models" || view === "extensions" ? engine?.kind === "voxloom" : true)

/** The settings menu, by heading. */
export function settingsMenu(available: readonly Page[]): Array<{ group: string; pages: Page[] }> {
  const groups: Array<{ group: string; pages: Page[] }> = []
  for (const page of available) {
    if (page.group === undefined) continue
    const last = groups.at(-1)
    if (last?.group === page.group) last.pages.push(page)
    else groups.push({ group: page.group, pages: [page] })
  }
  return groups
}

/** The views that open inside the settings menu instead of the main sidebar. */
export const isSettingsView = (view: View): boolean => pages.some((page) => page.view === view && page.group !== undefined)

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
  | { kind: "linked"; id: string }
  | { kind: "agent"; botId: string; ref: string | undefined }
  | { kind: "group"; botId: string; groupId: string }
  | { kind: "earlier"; id: string }
  | { kind: "page"; view: View | "settings"; tab?: SettingsTab }

export interface JumpItem {
  key: string
  label: string
  detail: string
  icon: PageIcon
  target: Destination
  unread?: boolean
  draft?: boolean
  disabled?: string
}

export interface JumpSource {
  linked?: {id: string; name: string; draft: boolean}[]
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
  for (const row of source.linked ?? []) {
    items.push({ key: "pm:" + row.id, label: row.name, icon: "cloud", detail: "A2A",
      target: { kind: "linked", id: row.id }, draft: row.draft })
  }
  for (const row of source.groups) {
    items.push({
      key: "group:" + row.groupId, label: row.name, icon: "users",
      detail: ["群聊", row.place.homeName, row.place.away ? "不在线" : ""].filter(Boolean).join(" · "),
      target: { kind: "group", botId: row.botId, groupId: row.groupId },
      unread: unreadShown(row, source.selectedGroup) > 0,
      draft: source.groupDraft(row.groupId),
    })
  }
  for (const { view, tab, label, detail, icon } of source.pages) {
    items.push({ key: `page:${view}:${tab ?? ""}`, label, detail, icon, target: { kind: "page", view, ...(tab === undefined ? {} : { tab }) } })
  }
  for (const row of source.earlier) {
    if (row.draft) continue
    items.push({ key: "earlier:" + row.id, label: row.title, detail: isTopicThread(row.id) ? "话题" : "更早的对话 · 只能查看", icon: "message", target: { kind: "earlier", id: row.id } })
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
    const words = [label, normalize(item.detail), item.unread ? "unread 未读" : "", item.draft ? "draft 草稿" : ""].join(" ")
    if (!parts.every(word => words.includes(word))) return []
    const rank = term === "" ? (item.unread || item.draft ? 0 : 1)
      : label === term ? 0 : label.startsWith(term) ? 1 : 2
    return [{ item, rank }]
  })
  return matches.sort((a, b) => a.rank - b.rank).map(match => match.item)
}
