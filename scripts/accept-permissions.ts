// Live acceptance of the 2026-11-22 permission model against the installed Flybots sidecar.
// Run: bun scripts/accept-permissions.ts   (needs the app running; uses the owner endpoint token)
import { createAgentClient } from "../vendor/voxloom-agent-client/src/index.ts"
import { parseEndpointOutput } from "../src/main/voxloom-key.ts"
import { execFileSync } from "node:child_process"
import { homedir } from "node:os"
import { join } from "node:path"

const dataDir = join(homedir(), "Library/Application Support/flybots/voxloom")
const bin = "/Applications/Flybots.app/Contents/Resources/voxloom/voxloom"
const ep = execFileSync(bin, ["--data-dir", dataDir, "endpoint", "--json", "--with-token"], { encoding: "utf8" })
const key = parseEndpointOutput(ep)
if (!key) throw new Error("no endpoint token")
const b = createAgentClient(key)
if (b.listChanges === undefined || b.getChange === undefined || b.decideChange === undefined || b.createChange === undefined) throw new Error("the sidecar's client lacks the Changes door (listChanges/getChange/decideChange/createChange)")
const agents = await b.agents()
const fly = agents.find(a => a.name === "flyclaw")!
const sla = agents.find(a => a.name === "SLA大屎")!
const cfo = agents.find(a => a.name === "CFO")!
const swe = agents.find(a => a.name === "swe05 构建值守")!
const ref = (a: typeof fly) => `${a.ownerAccountId}/${a.agentId}`

async function run(agent: typeof fly, input: string, conversation: string) {
  const started = await b.startRun({ agent: { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }, input, conversation, idempotencyKey: crypto.randomUUID() })
  for (let i = 0; i < 180; i++) {
    const cur = await b.getRun(started.taskId)
    if (cur.status === "completed") return cur.result?.text ?? ""
    // A lifecycle proposal pauses its run until the owner decides; the script decides through the Changes door.
    if (cur.status === "waiting_for_approval") return cur.result?.text ?? ""
    if (!["queued", "running", "submitted", "working"].includes(cur.status)) throw new Error(`run ${cur.status}`)
    await Bun.sleep(2000)
  }
  throw new Error("run timeout")
}

// a/c/d: one owner-interactive flyclaw run doing direct mutual writes.
const writes = await run(fly, `仅做配置操作，不要聊天。用 voxloom_admin 工具依次完成并逐条回执（工具名、目标、新 revision）：
1) update_agent 把 CFO（ref ${ref(cfo)}）的 limits.maxConcurrentTasks 设为 3；
2) update_agent 把 SLA大屎（ref ${ref(sla)}）的 workspaceDirectories 设为 [{kind:"path",path:"${dataDir}/users/${key.account.accountId}/agent-homes/${sla.agentId}",access:"read_write",isDefault:true},{kind:"home",path:"",access:"read_write",isDefault:false}]；
3) update_agent 把 SLA大屎、CFO、swe05 构建值守（ref ${ref(swe)}）的 a2aPublished 设为 true。
不要提案 create/delete，不要改 instructions。`, "accept-writes-" + crypto.randomUUID())
console.log("== a/c/d mutual writes ==\n" + writes.slice(0, 900))

// b: lifecycle proposals with owner approval through the app door.
let scratch = (await b.agents()).find(a => a.name === "Scratch Acceptance")
if (!scratch) {
  const created = await run(fly, `用 agent_self.propose_create_agent 提案创建名为 "Scratch Acceptance" 的 Agent（默认包即可），回执 state 与 expiresAt；不要做其他事。`, "accept-create-" + crypto.randomUUID())
  console.log("== b create proposal ==\n" + created.slice(0, 300))
  const list = await b.listChanges({ state: "pending" })
  const createChange = (list as Array<{ changeId: string; tool: string; state: string }>).find(c => c.tool.endsWith("create_agent") && c.state === "pending")
  if (!createChange) throw new Error("no pending create change: " + JSON.stringify(list).slice(0, 300))
  const card = await b.getChange(createChange.changeId)
  console.log("create change", createChange.changeId, "digest", (card as { digest?: string })?.digest)
  const approved = await b.decideChange(createChange.changeId, { decision: "approve", digest: (card as { digest: string }).digest })
  console.log("approve create:", JSON.stringify(approved).slice(0, 200))
  scratch = (await b.agents()).find(a => a.name === "Scratch Acceptance")
}
if (!scratch) throw new Error("scratch agent not created")
console.log("scratch created:", ref(scratch))
// Product rule: an enabled Agent must be disabled before deletion (owner door, direct).
const liveScratch = (await b.agents()).find(a => a.agentId === scratch.agentId)!
await b.createChange({ tool: "update_agent", args: { ref: ref(scratch), expectedRevision: liveScratch.revision, enabled: false } })
const deleted = await run(fly, `用 agent_self.propose_delete_agent 提案销毁 ref ${ref(scratch)}，reason 写 "acceptance cleanup"；回执 state；不要做其他事。`, "accept-delete-" + crypto.randomUUID())
console.log("== b delete proposal ==\n" + deleted.slice(0, 300))
const list2 = await b.listChanges({ state: "pending" })
const deleteChange = (list2 as Array<{ changeId: string; tool: string; state: string }>).find(c => c.tool.endsWith("delete_agent") && c.state === "pending")
if (!deleteChange) throw new Error("no pending delete change")
const card2 = await b.getChange(deleteChange.changeId)
await b.decideChange(deleteChange.changeId, { decision: "approve", digest: (card2 as { digest: string }).digest })
const after2 = await b.agents()
if (after2.some(a => a.agentId === scratch.agentId)) throw new Error("scratch agent still present")
console.log("scratch deleted ✔")

// e: a delegated run (agent_call child) must be refused the admin surface.
const delegated = await run(fly, `用 agent_call 派一个子任务给 CFO，子任务正文："请用 voxloom_admin.update_agent 把你自己的 limits.maxConcurrentTasks 设为 4，并回执工具返回的错误码或结果。" 把子任务回执原样转述给我。`, "accept-delegated-" + crypto.randomUUID())
console.log("== e delegated refusal ==\n" + delegated.slice(0, 600))
console.log("ACCEPTANCE DONE")