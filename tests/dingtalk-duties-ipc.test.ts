import { expect, test } from "bun:test"
import { AgentApiError, type AgentInfo, type AgentRef, type DutyAction, type DutyResult } from "../vendor/voxloom-agent-client/src/index.ts"
import { CHANNELS, CHANNEL_SURFACES, IpcValidationError, parsers } from "../src/shared/ipc.ts"
import { manageDingTalkDuty } from "../src/main/dingtalk-duties.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { FakeBackend, FakeBot } from "./fakes.ts"

const twin = "2ed64170-9d5a-4ef4-911e-11ae74299af3"
const group = "94afe094-cb9d-4fe0-9cb6-529dc8abd13d"
const target = { botId: "ssh-a", ownerAccountId: "o", agentId: "sla" }
const parse = (action: unknown) => parsers[CHANNELS.dingTalkDuties]({ ...target, action }).action
const edit = (patch: unknown) => ({ kind: "configure", twinId: twin, groupId: group, expectedRevision: 1, patch })

test("DingTalk duties accept bounded window input and preserve omission, explicit empty arrays and inheritance", () => {
  expect(CHANNEL_SURFACES[CHANNELS.dingTalkDuties]).toEqual(["main"])
  for (const action of [{ kind: "list" }, { kind: "create" }, { kind: "create", profileId: "dws-" + twin }, { kind: "bind", twinId: twin, candidateId: group },
    { kind: "toggleTwin", twinId: twin, expectedRevision: 3, enabled: false }, edit({ enabled: false }), edit({ aliasOverride: null }),
    edit({ defaultReceiver: false, aliasOverride: [], monitorEnabled: false }), edit({ aliasOverride: ["发布助手", "a-b_2"], instructions: "🟢\n处理发布", replyMode: "approval", monitorAction: "owner", selfTriggerEnabled: false, hostExecutionAuthorized: false })]) expect<unknown>(parse(action)).toEqual(action)
  expect(parse({ kind: "search", twinId: twin, query: " 周报 " })).toEqual({ kind: "search", twinId: twin, query: "周报" })
})

test("rejects omitted ownership, arbitrary routes, sparse aliases and extra mutation fields", () => {
  expect(() => parsers[CHANNELS.dingTalkDuties]({ botId: "b", agentId: "a", action: {kind:"create"} })).toThrow(IpcValidationError)
  for (const key of ["agentId", "ownerAccountId"]) expect(() => parsers[CHANNELS.dingTalkDuties]({ ...target, [key]: "..", action: { kind: "list" } })).toThrow(IpcValidationError)
  const actions = [{ kind: "list", origin: "https://evil.invalid" }, { kind: "create", agentId: "peer" }, { kind: "listAll" }, { kind: "create", profileId: "dws" }, { kind: "create", profileId: "../default" }, { kind: "create", profileId: twin }, { kind: "create", profileId: 1 },
    { kind: "search", twinId: "../x", query: "test" }, { kind: "search", twinId: twin, query: "\r" }, {kind:"search",twinId:twin,query:"a".repeat(513)},
    { kind: "bind", twinId: twin, candidateId: "raw-dingtalk-id" }, { kind: "toggleTwin", twinId: twin, expectedRevision: 0, enabled: false },
    edit({}), edit({ foo: "bar" }), edit({ enabled: 0 }), edit({ aliasOverride: new Array(2) }), edit({ aliasOverride: ["@user"] }),
    edit({ aliasOverride: Array(9).fill("a") }), edit({ aliasOverride: ["a".repeat(33)] }), edit({ instructions: "x".repeat(4001) }),
    edit({ instructions: "\uD800" }), edit({ instructions: "a\0b" }), edit({ replyMode: "public" }), edit({ monitorAction: 1 })]
  for (const action of actions) expect(() => parse(action)).toThrow(IpcValidationError)
})

class DutyBackend extends FakeBackend {
  directory: AgentInfo[] = [ { ref:"o/sla", ownerAccountId:"o",agentId:"sla",name:"SLA",revision:1,kind:"local",enabled:true,
    access:"owner",serviceProfile:"local",callable:{submitTask:true,getTask:true,update:true} } ]
  actions: Array<[AgentRef, DutyAction]> = []
  listing: Extract<DutyResult,{kind:"list"}> = {kind:"list",twins:[]}
  beforeAgents?: () => void
  beforeDone?: () => void
  constructor() { super(); this.metaValue.capabilities.dingTalkDuties = true }
  override async agents(): Promise<AgentInfo[]> { this.beforeAgents?.(); return this.directory }
  async dingTalkDuties(ref: AgentRef, action: DutyAction): Promise<DutyResult> {
    this.fail("duty"); this.actions.push([ref, action]); this.beforeDone?.()
    return action.kind === "list" ? this.listing : { kind:"changed" }
  }
}
function setup() {
  const backend = new DutyBackend(), bot = new FakeBot(target.botId, backend), registry = new BackendRegistry([bot])
  let owner = "o"
  return { backend, bot, setOwner: (value: string) => { owner = value },
    call: (action: DutyAction) => manageDingTalkDuty(registry, { ...target, action }, () => owner) }
}

test("DingTalk service writes through the selected engine with the owner and a minimal CAS mute patch", async () => {
  const { backend, call } = setup(), action = parse(edit({ enabled:false }))
  expect(await call(action)).toEqual({ kind:"changed" })
  expect(backend.actions).toEqual([[{ ownerAccountId: "o", agentId: "sla" }, action]])
})

test("rejects stale engines, foreign owners, imported A2A cards, and unprivileged usage keys", async () => {
  const { backend, call } = setup()
  backend.metaValue.capabilities.dingTalkDuties = false
  await expect(call({ kind:"list" })).rejects.toMatchObject({ code:"unsupported" })
  backend.metaValue.capabilities.dingTalkDuties = true
  const agent = backend.directory[0]!
  backend.directory = [{...agent, ownerAccountId:"other"}, {...agent, kind:"a2a"}]
  await expect(call({ kind:"create" })).rejects.toMatchObject({ code:"forbidden" })
  expect(backend.actions).toHaveLength(0)
  backend.directory = [agent]; backend.failures.duty = [new AgentApiError("scope_required", "secret-diagnostic", 403, "operator_required")]
  await expect(call({ kind:"list" })).rejects.toMatchObject({ code:"scope_required", message: expect.stringContaining("管理权限") })
})

test("stale owner after account refresh or async dispatch never writes across accounts, or returns another account’s list", async () => {
  const { backend, call, setOwner } = setup()
  setOwner("wrong"); await expect(call({kind:"create"})).rejects.toMatchObject({code:"account_changed"})
  setOwner("o"); backend.beforeAgents = () => setOwner("new")
  await expect(call({kind:"create"})).rejects.toMatchObject({code:"account_changed"})
  expect(backend.actions).toHaveLength(0)
  setOwner("o"); delete backend.beforeAgents; backend.beforeDone = () => setOwner("other")
  await expect(call({kind:"list"})).rejects.toMatchObject({code:"account_changed"})
})

test("DWS recovery uses safe messages and an expired group selection requests a fresh search", async () => {
  const { backend, call } = setup()
  backend.failures.duty = [new AgentApiError("unavailable","token-or-origin",503,"twin_dws_not_connected"),
    new AgentApiError("revision_conflict","sensitive",409), new AgentApiError("conflict","sensitive",409)]
  await expect(call({kind:"create"})).rejects.toMatchObject({code:"dws_identity_unavailable",message:expect.stringContaining("个人资源 → 工作帐号 → 钉钉 DWS")})
  await expect(call({ kind:"bind",twinId:twin,candidateId:group })).rejects.toMatchObject({code:"revision_conflict",message:expect.stringContaining("重新搜索")})
  await expect(call({kind:"create"})).rejects.toMatchObject({code:"conflict",message:expect.stringContaining("请刷新组织列表并重新选择")})
})

test("an explicit profile never falls back to a legacy engine's default DingTalk account", async () => {
  const { backend, call } = setup(), action: DutyAction = { kind:"create", profileId:"dws-" + twin }
  await expect(call(action)).rejects.toMatchObject({code:"duty_profiles_unsupported"})
  expect(backend.actions).toHaveLength(0)
  backend.metaValue.capabilities.dingTalkDutyProfiles = true
  await expect(call(action)).rejects.toMatchObject({code:"duty_profiles_unsupported"})
  backend.metaValue.capabilities.dingTalkDutyOrganizations = true
  expect(await call(action)).toEqual({kind:"changed"})
  expect(backend.actions[0]?.[1]).toEqual(action)
  await expect(call({ kind:"list" })).rejects.toMatchObject({code:"duty_profile_catalog_invalid"})
})


test("legacy identity labels are never sent to the organization picker; native catalog names are preserved", async () => {
  const {backend,call}=setup()
  const t={id:twin,name:"张三的分身",enabled:true,revision:1,state:null,groups:[],profileId:"dws-"+group,profileLabel:"平头哥半导体 · 张三"}
  backend.metaValue.capabilities.dingTalkDutyProfiles=true
  backend.listing={kind:"list",profiles:[{id:t.profileId,label:t.profileLabel,aliases:["张三"]}],twins:[t]}
  const old=await call({kind:"list"})
  expect(JSON.stringify(old)).not.toContain("张三")
  expect(old).toMatchObject({organizationDirectory:"legacy",twins:[{id:twin}]})
  backend.metaValue.capabilities.dingTalkDutyOrganizations=true
  const labels=["平头哥半导体","阿里巴巴"]
  backend.listing={kind:"list",profiles:labels.map((label,i)=>({id:"dws-"+(i ? twin : group),label,aliases:["张三"]})),twins:[]}
  const native=await call({kind:"list"})
  expect(native).toMatchObject({organizationDirectory:"native",profiles:labels.map(label=>({label}))})
  expect(JSON.stringify(native)).not.toContain("张三")
})

test("total native organization discovery failure is actionable and cannot look like an empty catalog",async()=>{
  const {backend,call}=setup()
  backend.failures.duty=[new AgentApiError("unavailable","private-diagnostic",503,"twin_native_dws_profiles_unavailable")]
  await expect(call({kind:"list"})).rejects.toMatchObject({code:"dws_organization_discovery_failed",message:expect.stringContaining("个人资源 → 工作帐号 → 钉钉 DWS")})
})


test("native-only owner notification explains that the change was not saved",async()=>{
  const {backend,call}=setup()
  backend.failures.duty=[new AgentApiError("invalid_request","private-diagnostic",409,"twin_native_owner_notify_unavailable")]
  await expect(call({kind:"configure",twinId:twin,groupId:group,expectedRevision:1,patch:{monitorEnabled:true,monitorAction:"owner"}})).rejects.toMatchObject({message:expect.stringContaining("设置未保存")})
})

test("a selected organization's actual search rejection is distinct from network failure and never leaks CLI credentials",async()=>{
  const {backend,call}=setup(),search: DutyAction={kind:"search",twinId:twin,query:"项目群"}
  for (const [toolCode,phrase] of [["twin_dws_search_auth_rejected","拒绝了所选组织的群搜索授权"],["twin_dws_search_network_unavailable","未能连接钉钉服务"]] as const) {
    backend.failures.duty=[new AgentApiError("unavailable","raw-cli-auth-code-secret",503,toolCode)]
    try { await call(search); throw Error("expected DWS rejection") }
    catch(e) { expect((e as Error).message).toContain(phrase); expect((e as Error).message).not.toMatch(/raw-cli|重新登录/) }
  }
})

test("offline organization diagnostics cross IPC as names and public reasons only, without a selectable handle",async()=>{
  const {backend,call}=setup()
  backend.metaValue.capabilities.dingTalkDutyProfiles=true; backend.metaValue.capabilities.dingTalkDutyOrganizations=true
  const raw={label:"平头哥半导体",reason:"network" as const,rawProfileId:"private-selector",userName:"private-name"}
  backend.listing={kind:"list",twins:[],profiles:[],organizationCatalogIncomplete:true,unavailableOrganizations:[raw]}
  expect(await call({kind:"list"})).toEqual({kind:"list",organizationDirectory:"native",twins:[],profiles:[],organizationCatalogIncomplete:true,unavailableOrganizations:[{label:"平头哥半导体",reason:"network"}]})
})
