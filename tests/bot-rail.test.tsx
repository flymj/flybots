// The rail's Agent actions: Share over A2A is offered for a local Agent only, never for one on a server (renderToStaticMarkup).
import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { AgentView, BotView } from "../src/shared/model.ts"
import { BotRail } from "../src/renderer/components/BotRail.tsx"

const noop = () => undefined
const agent: AgentView = { ref: "o/a1", ownerAccountId: "o", agentId: "a1", name: "Builder", enabled: true, owned: true, callable: true, kind: "local" }
const bot = (extra: Partial<BotView> = {}): BotView => ({ id: "voxloom", kind: "voxloom", name: "VoxLoom", removable: false, hasKey: false, capabilities: { bundles: true } as BotView["capabilities"], ...extra })
const rail = (b: BotView, entry = agent) => renderToStaticMarkup(createElement(BotRail, {
  bots: [b], selectedBotId: b.id, groups: { [b.id]: { agents: [entry], error: null } }, selectedRef: agent.ref, status: null,
  onSelectBot: noop, onReadGroup: async () => undefined, onSelect: noop, onExport: noop, onPublish: noop, sharing: null, onImport: noop, onNewAgent: noop,
}))

describe("BotRail Agent actions", () => {
  test("a local Agent offers Share over A2A and Export", () => {
    const html = rail(bot())
    expect(html).toContain("Share over A2A")
    expect(html).toContain("Export .vxagent")
  })
  test("an Agent on a server offers Export only: sharing it is not built", () => {
    const html = rail(bot({ id: "srv-1", name: "devbox", server: "devbox" }))
    expect(html).not.toContain("Share over A2A")
    expect(html).toContain("Export .vxagent")
  })
})

test("rail avatars identify the A2A provider before the name, including VoxLoom aliases", () => {
  const direct = rail(bot({ kind: "a2a", name: "Linus", host: "api.qoder.com" }))
  expect(direct).toMatch(/>Q<\/span><span class="agent-name">Linus</)
  const alias: AgentView = { ...agent, name: "PM", kind: "a2a", a2aSummary: {
    host: "api.qoder.com.cn", auth: "bearer", pinned: false, allowPrivate: false, skills: [],
  } }
  expect(rail(bot(), alias)).toMatch(/>Q<\/span><span class="agent-name">PM</)
  expect(rail(bot({ kind: "a2a", name: "QCA", host: "other.example" }))).toMatch(/>A<\/span><span class="agent-name">QCA</)
  expect(rail(bot())).not.toContain("rail-origin-avatar")
})
