import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import type { A2aInviteView, AgentView } from "../src/shared/model.ts"
import { buildNetworkAgents, inviteStatus, sortA2aInvites } from "../src/renderer/state/network-agents.ts"
import { NetworkPage } from "../src/renderer/components/NetworkPage.tsx"

const NOW = 1_700_000_000_000

const agent = (id: string, name: string, overrides: Partial<AgentView> = {}): AgentView => ({
  ref: `acct-1/${id}`,
  ownerAccountId: "acct-1",
  agentId: id,
  name,
  enabled: true,
  owned: true,
  kind: "local",
  callable: true,
  ...overrides,
})

const invite = (tokenId: string, agentId: string, agentName: string, overrides: Partial<A2aInviteView> = {}): A2aInviteView => ({
  tokenId,
  agentRef: `acct-1/${agentId}`,
  agentName,
  label: null,
  wakeOnInbound: false,
  createdAt: NOW - 10_000,
  expiresAt: NOW + 100_000,
  lastUsedAt: null,
  revokedAt: null,
  ...overrides,
})

describe("NetworkPage — agent grouping, invite sorting and navigation", () => {
  test("sortA2aInvites orders active most-recently-used first, then expired, then revoked", () => {
    const rows: A2aInviteView[] = [
      invite("tok-revoked", "sla", "SLA大屎", { revokedAt: NOW - 100, lastUsedAt: NOW - 50 }),
      invite("tok-expired", "sla", "SLA大屎", { expiresAt: NOW - 1, lastUsedAt: NOW - 20 }),
      invite("tok-unused", "sla", "SLA大屎", { createdAt: NOW - 5_000, lastUsedAt: null }),
      invite("tok-old-used", "sla", "SLA大屎", { lastUsedAt: NOW - 2_000 }),
      invite("tok-latest", "sla", "SLA大屎", { lastUsedAt: NOW - 100 }),
    ]
    expect(sortA2aInvites(rows, NOW).map((r) => r.tokenId)).toEqual([
      "tok-latest",
      "tok-old-used",
      "tok-unused",
      "tok-expired",
      "tok-revoked",
    ])
    expect(inviteStatus(rows[0]!, NOW)).toBe("revoked")
    expect(inviteStatus(rows[1]!, NOW)).toBe("expired")
    expect(inviteStatus(rows[4]!, NOW)).toBe("active")
  })

  test("buildNetworkAgents merges local Agents and invites, placing recently active Agents first and excluding remote A2A Agents", () => {
    const localAgents = [
      agent("alpha", "Alpha"),
      agent("sla", "SLA大屎"),
      agent("remote", "Remote Peer", { kind: "a2a" }),
    ]
    const invites = [
      invite("tok-1", "sla", "SLA大屎", { lastUsedAt: NOW - 500, wakeOnInbound: true }),
      invite("tok-2", "sla", "SLA大屎", { lastUsedAt: null }),
      invite("tok-3", "orphan", "历史助手", { lastUsedAt: NOW - 1_000 }),
    ]
    const entries = buildNetworkAgents(localAgents, invites, NOW, { defaultMode: "context", overrides: { sla: "thread" } })
    expect(entries.map((e) => e.name)).toEqual(["SLA大屎", "历史助手", "Alpha"])
    expect(entries[0]).toMatchObject({ activeCount: 2, wakeCount: 1, latestUsedAt: NOW - 500, effectiveMode: "thread", modeSource: "override" })
    expect(entries[2]).toMatchObject({ activeCount: 0, wakeCount: 0, effectiveMode: "context", modeSource: "default" })
    expect(entries[0]?.agentRef).toBe("acct-1/sla")
    expect(buildNetworkAgents([], [], NOW)).toEqual([])
  })

  test("opens sharing first and keeps configuration out of the way", () => {
    const html = renderToStaticMarkup(
      <NetworkPage
        status={null}
        bots={[]}
        agents={[agent("sla", "SLA大屎"), agent("code", "代码大屎")]}
        readBots={async () => ({ ok: true, value: [] })}
        onOpenContacts={() => undefined} onShareAgent={() => undefined}
      />,
    )
    expect(html).toContain("network-page")
    expect(html).toContain("network-global")
    expect(html).toContain("A2A LAN 共享")
    expect(html).toContain("出站代理（Proxy）")
    expect(html).toContain("network-split")
    expect(html).toContain("本地 Agents")
    expect(html).toContain("SLA大屎")
    expect(html).toContain("代码大屎")
    for (const label of ["联系人", "我的分享", "已添加", "远程机器", "网络设置", "搜索本地 Agent"]) expect(html).toContain(label)
    expect(html).toMatch(/class="network-global"[^>]+hidden/)
    expect(html).not.toContain("acct-1/sla")
    expect(html).toContain("分享 A2A…")
    expect(html).toContain("外部消息汇入主对话")
    expect(html).toContain("仅记录在「外部动态」")
    expect(html).toContain("自动加入上下文（默认）")
    expect(html).toContain("直接进入主对话")
    expect(html).toContain("全局默认汇入")
  })
})

test("Saved connections distinguish direct Bots from imported Agents and keep manual setup closed", () => {
  const html = renderToStaticMarkup(<NetworkPage initialSection="external" status={null}
    bots={[{ id: "direct", kind: "a2a", name: "Direct", capabilities: null, removable: true, hasKey: true }]}
    agents={[agent("remote", "Imported", { kind: "a2a" })]} onOpenBot={() => {}} onImport={() => {}}
    readBots={async () => ({ ok: true, value: [] })} />)
  expect(html).toContain("Direct")
  expect(html).toContain("Imported")
  expect(html).toContain("已保存 · A2A")
  expect(html).toContain("粘贴直连链接")
  expect(html.match(/打开会话/g)).toHaveLength(2)
  expect(html).toContain('class="card advanced"')
  expect(html).not.toMatch(/<details[^>]+open/)
})
