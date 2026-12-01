// The Agents and Groups sections of the rail can be folded (renderToStaticMarkup with a stand-in localStorage; clicking is in rail-fold-browser.test.tsx).
import { afterEach, describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { AgentView, BotView } from "../src/shared/model.ts"
import type { GroupSummaryView } from "../src/shared/groups.ts"
import { BotRail } from "../src/renderer/components/BotRail.tsx"
import { GroupRail } from "../src/renderer/components/GroupRail.tsx"
import { RAIL_COLLAPSED_KEY } from "../src/renderer/state/rail-collapsed.ts"
import type { GroupListState } from "../src/renderer/state/groups.ts"

const noop = () => undefined
const G1 = "G0000000000000000000000001"
const G2 = "G0000000000000000000000002"

/** Makes `window.localStorage` hold `saved` for the duration of a render. */
function withStorage<T>(saved: Record<string, boolean> | null, run: () => T): T {
  const store = new Map<string, string>(saved === null ? [] : [[RAIL_COLLAPSED_KEY, JSON.stringify(saved)]])
  ;(globalThis as { window?: unknown }).window = { localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value) } } }
  return run()
}
afterEach(() => { delete (globalThis as { window?: unknown }).window })

const agent = (n: number): AgentView => ({ ref: `o/a${n}`, ownerAccountId: "o", agentId: `a${n}`, name: `Agent ${n}`, enabled: true, owned: true, callable: true, kind: "local" })
const bot = (extra: Partial<BotView> = {}): BotView => ({ id: "voxloom", kind: "voxloom", name: "VoxLoom", removable: false, hasKey: false, capabilities: { groups: true, bundles: true } as BotView["capabilities"], ...extra })

describe("Agents section", () => {
  const rail = (extra: { bots?: BotView[]; unread?: string[]; problem?: string; reads?: string[]; orderless?: boolean } = {}) => withStorage(extra.orderless === true ? null : { agents: true }, () => renderToStaticMarkup(createElement(BotRail, {
    bots: extra.bots ?? [bot({ ...(extra.problem === undefined ? {} : { problem: extra.problem }) }), bot({ id: "srv", name: "devbox", server: "devbox" })], selectedBotId: "voxloom", groups: { voxloom: { agents: [agent(1), agent(2)], error: null }, srv: { agents: [agent(3)], error: null } }, selectedRef: null,
    status: null, onSelectBot: noop, onReadGroup: async () => undefined, onSelect: noop, onExport: noop, onPublish: noop, sharing: { message: "Could not share", error: true }, onImport: noop, onNewAgent: noop,
    unreadByBot: { srv: extra.unread ?? [] },
  })))

  test("expanded by default: rows shown, the heading is a toggle with aria-expanded true", () => {
    const html = rail({ orderless: true })
    expect(html).toContain("Agent 1")
    expect(html).toMatch(/<button[^>]*class="rail-fold"[^>]*aria-expanded="true"[^>]*aria-controls="/u)
  })

  test("collapsed: rows are not rendered, a muted count is, and + and Import Agent… stay", () => {
    const html = rail()
    expect(html).not.toContain("Agent 1")
    expect(html).not.toContain('class="agents"><li')
    expect(html).toMatch(/aria-expanded="false"/u)
    expect(html).toMatch(/class="muted rail-count">3</u)
    expect(html).toContain("Import Agent…")
    expect(html).toContain('aria-label="New Agent"')
  })

  test("collapsed: warnings of the bot and of saving stay visible", () => {
    const html = rail({ problem: "VoxLoom is not running" })
    expect(html).toContain("VoxLoom is not running")
    expect(html).toContain("Could not share")
  })

  test("collapsed: a row with new activity shows the unread dot by the heading; none shows nothing", () => {
    expect(rail({ unread: ["o/a3"] })).toMatch(/class="rail-title".*class="unread-dot"/u)
    expect(rail()).not.toContain("unread-dot")
  })

  test("the collapsed list still has its element (aria-controls resolves)", () => {
    const html = rail()
    const id = /aria-controls="([^"]+)"/u.exec(html)?.[1]
    expect(id).toBeDefined()
    expect(html).toContain(`<ul id="${id}"`)
  })
})

describe("Groups section", () => {
  const place = { homeBotId: "voxloom", homeName: "This computer", viaHome: true, away: false, reason: null, since: null, legacy: false }
  const row = (groupId: string, partial: Partial<GroupSummaryView> = {}): GroupSummaryView => ({ groupId, botId: "voxloom", place, name: `Crew ${groupId.slice(-1)}`, routing: { policy: "mention_only" }, memberCount: 2, agentCount: 1, headSeq: 3, lastActivityAt: 1, lastMessage: null, readSeq: 0, unread: 0, ...partial })
  const list = (rows: GroupSummaryView[], error: string | null = null): GroupListState => ({ status: error === null ? "ok" : "failed", rows, error: error === null ? null : { code: "x", message: error } })
  const rail = (saved: Record<string, boolean> | null, rows: GroupSummaryView[], selected: string | null = null, held: Record<string, number> = {}, error: string | null = null) =>
    withStorage(saved, () => renderToStaticMarkup(createElement(GroupRail, { bots: [bot()], list: list(rows, error), selectedGroupId: selected, onSelect: noop, onNew: noop, held })))

  test("expanded: rows shown and the heading toggle says so", () => {
    const html = rail(null, [row(G1)])
    expect(html).toContain("Crew 1")
    expect(html).toMatch(/class="rail-fold"[^>]*aria-expanded="true"/u)
  })

  test("collapsed: no rows, the count, the + stays, summed unread (99+ style) and draft badge show; the open group is not counted", () => {
    const html = rail({ groups: true }, [row(G1, { unread: 3 }), row(G2, { unread: 4 })], null, { [G2]: 1 })
    expect(html).not.toContain("Crew 1")
    expect(html).toMatch(/class="muted rail-count">2</u)
    expect(html).toContain('aria-label="New group"')
    expect(html).toContain('aria-label="7 unread"')
    expect(html).toContain("group-draft-badge")
    const open = rail({ groups: true }, [row(G1, { unread: 3 }), row(G2, { unread: 4 })], G2, { [G2]: 1 })
    expect(open).toContain('aria-label="3 unread"')
    expect(open).not.toContain("group-draft-badge")
    expect(rail({ groups: true }, [row(G1, { unread: 150 })])).toContain(">99+<")
    expect(rail({ groups: true }, [row(G1)])).not.toContain("unread")
  })

  test("collapsed: a failure to read the groups stays visible", () => {
    expect(rail({ groups: true }, [], null, {}, "Could not read groups")).toContain("Could not read groups")
  })

  test("the state of one section does not fold the other", () => {
    expect(rail({ agents: true }, [row(G1)])).toContain("Crew 1")
  })

  test("storage that throws leaves the section expanded", () => {
    ;(globalThis as { window?: unknown }).window = { get localStorage(): never { throw new Error("blocked") } }
    expect(renderToStaticMarkup(createElement(GroupRail, { bots: [bot()], list: list([row(G1)]), selectedGroupId: null, onSelect: noop, onNew: noop }))).toContain("Crew 1")
  })
})
