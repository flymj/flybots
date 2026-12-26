import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import type { AgentView, AppStatus, BotView } from "../src/shared/model.ts"
import type { GroupSummaryView } from "../src/shared/groups.ts"
import { isSettingsView, jumpItems, matchingItems, navigationPages, settingsEngine, settingsMenu, type JumpSource } from "../src/renderer/state/navigation.ts"
import { SettingsMenu } from "../src/renderer/components/SettingsMenu.tsx"
import { QuickSwitch } from "../src/renderer/components/QuickSwitch.tsx"
import { WorkspacePlaceholder } from "../src/renderer/components/WorkspacePlaceholder.tsx"
import { WelcomeCard } from "../src/renderer/components/Welcome.tsx"
import { welcome } from "../src/renderer/state/welcome.ts"

const local: BotView = {
  id: "voxloom", name: "VoxLoom", kind: "voxloom", hasKey: false, removable: false,
  capabilities: { changes: true, changeFields: true, groups: true } as BotView["capabilities"],
}
const peer: BotView = { ...local, id: "peer", name: "Coauthor", kind: "a2a", capabilities: null }
const agent: AgentView = { ref: "a", agentId: "a", ownerAccountId: "o", name: "Reviewer", callable: true, enabled: true, owned: true }
const group: GroupSummaryView = {
  groupId: "g", botId: "server", name: "架构评审", routing: { policy: "mention_only" },
  memberCount: 2, agentCount: 1, headSeq: 3, lastActivityAt: 1, lastMessage: null, readSeq: 0, unread: 2,
  place: { homeName: "devbox", homeBotId: "server", viaHome: true, away: false, legacy: false, reason: null, since: null },
}
const status: AppStatus = {
  sidecar: { state: "running", ready: { model: "ready", executor: "connected", agent: null } },
  login: "ok", dataDir: null, shortcut: { state: "off", accelerator: "" },
  versions: { app: "1", sdk: "1", apiMajor: 1, apiRevision: 4 },
}
const source: JumpSource = {
  bots: [local, { ...local, id: "server", server: "devbox", name: "devbox" }, peer],
  agents: {
    voxloom: { agents: [agent, { ...agent, ref: "b", name: "Blocked", callable: false, callableReason: "No access" }], error: null },
    server: { agents: [agent], error: null },
  },
  groups: [group], selectedGroup: null, pages: navigationPages(local),
  earlier: [{ id: "old", title: "Previous notes", lastActivityAt: 1, draft: false, busy: false }],
  unread: { voxloom: ["a"] }, agentDraft: id => id === "server", groupDraft: () => false,
}
const noop = () => {}

describe("quick switch", () => {
  const match = (query: string) => matchingItems(jumpItems(source), query)
  test("keeps identical names on different machines separate, supports CJK and full-width input", () => {
    expect(match("Reviewer")).toHaveLength(2)
    expect(match("  ＲＥＶＩＥＷ　 DevBox ").map(item => item.target)).toEqual([{ kind: "agent", botId: "server", ref: "a" }])
    expect(match("评审 DEVBOX")[0]?.target).toEqual({ kind: "group", botId: "server", groupId: "g" })
    expect(match("no matches")).toEqual([])
  })
  test("provides a route to unconnected peers and explains disabled Agents", () => {
    expect(match("coauthor")[0]?.target).toEqual({ kind: "agent", botId: "peer", ref: undefined })
    expect(match("blocked")[0]?.disabled).toBe("No access")
    expect(match("previous")[0]?.target).toEqual({ kind: "earlier", id: "old" })
  })
  test("unread and draft searches use the same badges as the sidebar", () => {
    expect(match("unread").map(item => item.label)).toEqual(["Reviewer", "架构评审"])
    expect(match("draft").map(item => item.target)).toEqual([{ kind: "agent", botId: "server", ref: "a" }])
    expect(matchingItems(jumpItems({ ...source, selectedGroup: "g" }), "unread").map(item => item.label)).toEqual(["Reviewer"])
    expect(match("")[0]?.unread).toBe(true)
  })
  test("respects page capabilities and exposes keyboard access", () => {
    for (const term of ["联系人", "Contacts", "名片"]) expect(match(term)[0]?.target).toEqual({ kind: "page", view: "contacts" })
    expect(match("连接与分享")[0]?.target).toEqual({ kind: "page", view: "network" })
    expect(match("MCP")[0]?.target).toEqual({ kind: "page", view: "extensions" })
    expect(navigationPages(peer).map(item => item.view)).toEqual(["chat", "contacts", "settings", "settings", "computers", "network", "settings"])
    expect(renderToStaticMarkup(<QuickSwitch source={source} onPick={noop} />)).toContain("aria-keyshortcuts")
  })
})

describe("workspace setup and recovery", () => {
  const render = (props: Partial<Parameters<typeof WorkspacePlaceholder>[0]>) => renderToStaticMarkup(
    <WorkspacePlaceholder bot={local} status={status} catalog={undefined} error={null} onRetry={async () => {}}
      onNew={noop} onImport={noop} onSettings={noop} onNetwork={noop} {...props} />)
  test("a pending read, a successful empty read and an error are distinct", () => {
    expect(render({})).toContain("Loading Agents")
    const empty = render({ catalog: { agents: [], error: null } })
    expect(empty).toContain("Create an Agent")
    expect(empty).toContain("Import an Agent")
    const failed = render({ catalog: { agents: [], error: { code: "unavailable", message: "Backend timed out." } } })
    expect(failed).toContain("Backend timed out.")
    expect(failed).toContain("Try again")
    expect(failed).not.toContain("Create an Agent")
    expect(render({ bot: peer, catalog: { agents: [], error: null } })).toContain("打开“分享与网络”")
  })
  test("failed startup explains the problem and links to settings", () => {
    const html = render({ status: { ...status, sidecar: { state: "failed", reason: "Missing binary" } } })
    expect(html).toContain("Missing binary")
    expect(html).toContain("打开设置")
  })
  test("bundled setup offers secure providers and local discovery without a system installation command", () => {
    const descriptor = welcome({ ...status, sidecar: { ...status.sidecar, bundled: { version: "1" }, ready: { model: "missing", executor: "connected", agent: null } } }, local, { canAddModel: true })
    const html = renderToStaticMarkup(<WelcomeCard welcome={descriptor!} onAddModel={noop} onConnectTOne={noop} onModelEnabled={noop} />)
    expect(html).toContain("Connect T-One")
    expect(html).toContain("Connect a provider manually")
    expect(html).toContain("Ollama")
    expect(html).not.toContain("provisions add-provider")
    expect(html).not.toContain("terminal")
  })
})

describe("the engine settings are about", () => {
  const server: BotView = { ...local, id: "server", server: "devbox", name: "devbox" }
  test("models and tools stay in settings while a conversation with an outside Agent is open", () => {
    const engine = settingsEngine([peer, server, local], peer)
    expect(engine).toBe(local)
    const views = navigationPages(peer, engine).map(page => page.view)
    expect(views).toContain("models")
    expect(views).toContain("extensions")
    // Confirmations are the open bot's own; without any engine there is nothing to set.
    expect(views).not.toContain("changes")
    expect(settingsEngine([peer], peer)).toBeNull()
  })
  test("it is the selected Agent's own engine until another is picked", () => {
    expect(settingsEngine([local, server, peer], server)).toBe(server)
    expect(settingsEngine([local, server, peer], server, "voxloom")).toBe(local)
    expect(settingsEngine([server, peer], peer, "gone")).toBe(server)
  })
})

describe("the settings menu", () => {
  const menu = (bot: BotView, view: "settings" | "models" | "computers", tab: "general" | "engine" = "general") => renderToStaticMarkup(
    <SettingsMenu pages={navigationPages(bot)} view={view} tab={tab} updateAvailable onPick={noop} onBack={noop} />)
  test("every page has one name and stands in one place", () => {
    const pages = navigationPages(local)
    expect(new Set(pages.map(page => page.label)).size).toBe(pages.length)
    expect(pages.filter(page => page.group === undefined).map(page => page.label)).toEqual(["会话", "联系人", "待确认"])
    expect(settingsMenu(pages).map(({ group, pages: items }) => [group, items.map(page => page.label)])).toEqual([
      ["应用", ["通用", "输入与快捷键"]], ["Agent", ["模型", "技能与工具"]],
      ["设备与连接", ["我的电脑", "分享与网络"]], ["高级", ["引擎与备份"]],
    ])
    expect(isSettingsView("computers")).toBe(true)
    expect(isSettingsView("changes")).toBe(false)
  })
  test("marks exactly the page that is open, and leaves out what this backend has not", () => {
    const current = (html: string) => [...html.matchAll(/aria-current="page"[^>]*>.*?<\/svg>([^<]+)/gu)].map(found => found[1])
    expect(current(menu(local, "settings", "engine"))).toEqual(["引擎与备份"])
    expect(current(menu(local, "models"))).toEqual(["模型"])
    expect(current(menu(local, "computers"))).toEqual(["我的电脑"])
    expect(menu(peer, "settings")).not.toContain("技能与工具")
  })
  test("the switcher finds a settings page by its name or its English word", () => {
    const first = (query: string) => matchingItems(jumpItems(source), query)[0]?.target
    expect(first("我的电脑")).toEqual({ kind: "page", view: "computers" })
    expect(first("Engine")).toEqual({ kind: "page", view: "settings", tab: "engine" })
  })
})
