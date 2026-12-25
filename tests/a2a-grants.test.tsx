import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import type { A2aGrant, A2aGrantInput, A2aInviteInfo, ContactView } from "../vendor/voxloom-agent-client/src/index.ts"
import { A2aGrants } from "../src/main/a2a-grants.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { A2aAccessView, draftOf, grantOf, type A2aDraft } from "../src/renderer/components/A2aAccessEditor.tsx"
import type { A2aGrantInputView } from "../src/shared/a2a-grants.ts"
import type { McpServerView } from "../src/shared/extensions.ts"
import * as ipc from "../src/shared/ipc.ts"
import { FakeBackend, FakeBot } from "./fakes.ts"

const KEY = "0b8f8f5e-1111-4222-8333-444455556666"
const FRIEND = "contact:ct_0000000000000000000001"
const AGENT = { ownerAccountId: "acct-1", agentId: "maintainer" }
const MERGE: A2aGrantInputView = { full: false, servers: [{ serverId: "review", tools: [{ name: "merge", only: { project: ["team/app"] } }] }] }

class GrantBackend extends FakeBackend {
  grants: A2aGrant[] = []
  saved: Array<{ caller: string; grant: A2aGrantInput }> = []
  constructor(a2aGrants = true) {
    super()
    this.metaValue = { ...this.metaValue, capabilities: { ...this.metaValue.capabilities, a2aInvites: true, contacts: true, a2aGrants } }
  }
  override async agents() { return [{ ...AGENT, name: "Maintainer" }] as never }
  async listA2aInvites() { return [{ tokenId: KEY, label: "CI\u202E bot" }] as A2aInviteInfo[] }
  async listContacts() { return [{ contactId: "ct_0000000000000000000001", peer: { displayName: "Bob" } }] as ContactView[] }
  async listA2aGrants() { return this.grants }
  async setA2aGrant(_agent: unknown, caller: string, grant: A2aGrantInput) {
    this.saved.push({ caller, grant })
    this.grants = [{ caller, full: grant.full, updatedAt: 1, servers: grant.servers.map((server) => ({ ...server, changed: false, tools: server.tools.map((tool) => ({ ...tool, level: "write" as const })) })) }]
    return this.grants
  }
}

function setup(answer = true, backend = new GrantBackend()) {
  const asked: Array<{ full: boolean; message: string; detail: string }> = []
  const grants = new A2aGrants({ registry: new BackendRegistry([new FakeBot("voxloom", backend)]), confirm: async (input) => { asked.push(input); return answer } })
  return { backend, asked, grants }
}

describe("grants of outside A2A callers", () => {
  test("opening more asks in a native dialog that names the caller, the Agent, the tools and their limits", async () => {
    const { backend, asked, grants } = setup()
    const saved = await grants.set("voxloom", AGENT, KEY, MERGE)
    expect(saved.saved).toBe(true)
    expect(backend.saved).toEqual([{ caller: KEY, grant: MERGE }])
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({ full: false, message: "允许「CI bot」通过「Maintainer」使用这些工具？" })
    expect(asked[0]!.detail).toContain("review / merge（project 只能是 team/app）")

    await grants.set("voxloom", AGENT, KEY, { ...MERGE, full: true })
    expect(asked[1]).toMatchObject({ full: true })
    expect(asked[1]!.detail).toContain("运行命令")
  })

  test("a refused dialog saves nothing", async () => {
    const { backend, grants } = setup(false)
    expect(await grants.set("voxloom", AGENT, FRIEND, MERGE)).toEqual({ saved: false })
    expect(backend.saved).toEqual([])
  })

  test("without a dialog nothing can be opened", async () => {
    const backend = new GrantBackend()
    const grants = new A2aGrants({ registry: new BackendRegistry([new FakeBot("voxloom", backend)]) })
    await expect(grants.set("voxloom", AGENT, KEY, MERGE)).rejects.toThrow()
    expect(backend.saved).toEqual([])
  })

  test("taking back or saving the same does not ask; another limit or a changed server does", async () => {
    const { backend, asked, grants } = setup()
    await grants.set("voxloom", AGENT, FRIEND, MERGE)
    expect(asked[0]!.message).toContain("好友「Bob」")
    await grants.set("voxloom", AGENT, FRIEND, MERGE)
    expect(asked).toHaveLength(1)
    await grants.set("voxloom", AGENT, FRIEND, { full: false, servers: [{ serverId: "review", tools: [{ name: "merge" }] }] })
    expect(asked).toHaveLength(2)
    backend.grants[0]!.servers[0]!.changed = true
    await grants.set("voxloom", AGENT, FRIEND, { full: false, servers: [{ serverId: "review", tools: [{ name: "merge" }] }] })
    expect(asked).toHaveLength(3)
    await grants.set("voxloom", AGENT, FRIEND, { full: false, servers: [] })
    expect(asked).toHaveLength(3)
    expect(backend.saved.at(-1)!.grant).toEqual({ full: false, servers: [] })
  })

  test("a caller the engine does not know is refused, and an older engine says so", async () => {
    const { backend, asked, grants } = setup()
    await expect(grants.set("voxloom", AGENT, "0b8f8f5e-1111-4222-8333-444455557777", MERGE)).rejects.toThrow()
    expect([asked, backend.saved]).toEqual([[], []])
    expect((await setup(true, new GrantBackend(false)).grants.list("voxloom", AGENT)).status).toBe("unsupported")
  })

  test("the channels are for the main window and check what the page sends", () => {
    const parse = (input: Record<string, unknown>) => ipc.parsers[ipc.CHANNELS.a2aGrantsSet]({ botId: "voxloom", agent: AGENT, caller: KEY, grant: MERGE, ...input })
    expect(parse({})).toEqual({ botId: "voxloom", agent: AGENT, caller: KEY, grant: MERGE })
    expect(parse({ caller: FRIEND }).caller).toBe(FRIEND)
    for (const input of [{ caller: "team:x" }, { caller: "contact:nobody" }, { grant: { full: "yes", servers: [] } }, { confirmed: true },
      { grant: { full: false, servers: [{ serverId: "review", tools: [{ name: "merge", only: { project: [] } }] }] } }]) expect(() => parse(input)).toThrow()
  })
})

describe("the editor", () => {
  const server = (serverId: string, mountedAgents: string[]) => ({ serverId, label: serverId, mountedAgents }) as unknown as McpServerView
  const render = (draft: A2aDraft, readOnly = false) => renderToStaticMarkup(<A2aAccessView draft={draft} servers={[server("review", ["acct-1/maintainer"])]} changed={new Set(["review"])} agentRef="acct-1/maintainer"
    busy={false} notice={null} onChange={() => {}} onOpen={() => {}} onSave={() => {}} tools={{ review: { state: "ok", readOnly, tools: [
      { name: "get_change", level: "read", levelSource: "server", description: "" }, { name: "merge", level: "write", levelSource: "server", description: "", textArguments: ["project"] }] } }} />)

  test("a grant survives the round trip through the form, and blank limits mean no limit", () => {
    const grant = { caller: KEY, full: true, servers: [{ serverId: "review", changed: false, tools: [{ name: "merge", only: { project: ["team/app", "a, b"] } }, { name: "vote" }] }] }
    expect(grantOf(draftOf(grant))).toEqual({ full: true, servers: [{ serverId: "review", tools: grant.servers[0]!.tools }] })
    expect(grantOf({ full: false, servers: { review: { merge: { project: " \n" } }, other: {} } })).toEqual({ full: false, servers: [{ serverId: "review", tools: [{ name: "merge" }] }] })
  })

  test("read tools are shown as open, write tools can be ticked and limited, and gone tools can be cleaned up", () => {
    const html = render({ full: false, servers: { review: { merge: { project: "team/app" }, old: {} } } })
    expect(html).toContain("只读，已默认开放")
    expect(html).toContain("merge 的 project 允许的值")
    expect(html).toContain("已勾选 2 个")
    expect(html).toContain("已不可用")
    expect(html).toContain("之前的勾选已停用")
    expect(render({ full: false, servers: {} }, true)).toContain("这个服务设为只读，不能使用")
  })
})
