import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import type { A2aInviteView, AgentView } from "../src/shared/model.ts"
import { buildNetworkAgents, inviteStatus, sortA2aInvites } from "../src/renderer/state/network-agents.ts"
import { checkLan, checkProxy, checkRelay, CUSTOM_HOST, lanState, relayState } from "../src/renderer/state/network-form.ts"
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

  test("opens on the Agents to share, with the network settings one tab away", () => {
    const html = renderToStaticMarkup(
      <NetworkPage status={null} bots={[]} agents={[agent("sla", "SLA大屎"), agent("code", "代码大屎")]}
        readBots={async () => ({ ok: true, value: [] })} onOpenContacts={() => undefined} onShareAgent={() => undefined} />,
    )
    for (const text of ["SLA大屎", "代码大屎", "我的分享", "已添加", "网络设置", "分享…", "收到外部消息时", "默认（Agent 下次对话时能看到）", "只记在“外部消息”里", "马上进入主对话"]) expect(html).toContain(text)
    // The forms are there but not shown, so a half-typed one survives a look at another tab.
    expect(html).toMatch(/<div hidden="">.*中转服务器.*代理.*局域网共享（旧版直连）/u)
    expect(html).not.toContain("acct-1/sla")
  })

  test("without an Agent there is a way to make one or to add someone else's", () => {
    const html = renderToStaticMarkup(<NetworkPage status={null} bots={[]} readBots={async () => ({ ok: true, value: [] })} onCreateAgent={() => undefined} />)
    expect(html).toContain("分享你的第一个 Agent")
    expect(html).toContain("新建 Agent")
    expect(html).toContain("添加别人的 Agent")
  })
})

test("Saved connections distinguish direct Bots from imported Agents and keep manual setup closed", () => {
  const html = renderToStaticMarkup(<NetworkPage initialSection="external" status={null}
    bots={[{ id: "direct", kind: "a2a", name: "Direct", capabilities: null, removable: true, hasKey: true }]}
    agents={[agent("remote", "Imported", { kind: "a2a" })]} onOpenBot={() => {}} onImport={() => {}}
    readBots={async () => ({ ok: true, value: [] })} />)
  for (const text of ["Direct", "Imported", "已添加 2", "直连", "导入 Agent…", "手动添加连接", "旧版直连链接或手动填写地址"]) expect(html).toContain(text)
  expect(html.match(/打开会话/g)).toHaveLength(2)
  expect(html).not.toContain('aria-expanded="true"')
  expect(html).not.toContain('type="password"')
})

describe("the network forms check what is typed before it is sent", () => {
  const lan = { enabled: true, host: "", custom: "", port: "" }
  test("an address picked from the list, a typed one and an empty one", () => {
    expect(checkLan(lan)).toEqual({ ok: true, value: { enabled: true, host: null, port: null } })
    expect(checkLan({ ...lan, host: "192.168.1.20", port: "47900" })).toEqual({ ok: true, value: { enabled: true, host: "192.168.1.20", port: 47900 } })
    expect(checkLan({ ...lan, host: CUSTOM_HOST, custom: " 10.0.0.12 " })).toMatchObject({ value: { host: "10.0.0.12" } })
    expect(checkLan({ ...lan, host: CUSTOM_HOST })).toMatchObject({ ok: false })
    expect(checkLan({ ...lan, host: CUSTOM_HOST, custom: "http://10.0.0.12" })).toMatchObject({ ok: false })
    for (const port of ["80", "4.5", "x", "70000"]) expect(checkLan({ ...lan, port })).toMatchObject({ ok: false, message: expect.stringContaining("端口") })
  })
  test("only a manual proxy sends addresses, and a relay needs one", () => {
    expect(checkProxy({ mode: "direct", http: "junk", https: "", bypass: "" })).toEqual({ ok: true, value: { mode: "direct" } })
    expect(checkProxy({ mode: "manual", http: "http://127.0.0.1:7890", https: "", bypass: "" })).toEqual({ ok: true, value: { mode: "manual", httpProxy: "http://127.0.0.1:7890" } })
    expect(checkProxy({ mode: "manual", http: "http://a:b@host", https: "", bypass: "" })).toMatchObject({ ok: false })
    expect(checkRelay({ enabled: true, url: "", pin: "" })).toEqual({ ok: true, value: { enabled: false, url: null, certPin: null } })
    expect(checkRelay({ enabled: true, url: "http://user:pass@relay.example.com", pin: "" })).toMatchObject({ ok: false })
    expect(checkRelay({ enabled: false, url: "", pin: "" })).toEqual({ ok: true, value: { enabled: false, url: null, certPin: null } })
    expect(checkRelay({ enabled: true, url: "https://relay.example.com", pin: "abc" })).toMatchObject({ ok: false, message: expect.stringContaining("指纹") })
  })
  test("says when the engine still runs on the settings from before", () => {
    const view = { enabled: true, host: null, port: null, activePort: null, interfaces: [] }
    expect(lanState(view)).toMatchObject({ restart: true })
    expect(lanState({ ...view, activePort: 47822 })).toEqual({ text: "已开启，端口 47822", restart: false })
    expect(lanState({ ...view, enabled: false, activePort: 47822 })).toMatchObject({ restart: true })
    expect(lanState({ ...view, enabled: false })).toEqual({ text: "未开启", restart: false })
    expect(relayState({ enabled: true, url: null, certPin: null, configured: false, connected: false })).toMatchObject({ restart: true })
    expect(relayState({ enabled: true, url: null, certPin: null, configured: true, connected: true })).toMatchObject({ restart: false })
  })
})
