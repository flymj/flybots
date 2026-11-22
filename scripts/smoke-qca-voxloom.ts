// Run explicitly with Bun on macOS with Flybots open and VOXLOOM_QCA_PAT set.
// Only the expected synthetic request or challenge may cross between backends.
import { homedir } from "node:os"
import { join } from "node:path"
import { createAgentClient } from "../vendor/voxloom-agent-client/src/index.ts"
import { parseEndpointOutput } from "../src/main/voxloom-key.ts"
import { qcaProfile } from "../src/main/qca.ts"
import { isQcaCard } from "../src/shared/agent-url.ts"
import type { BotRecord } from "../src/main/settings.ts"

const directory = join(homedir(), "Library/Application Support/flybots")
const settings: { bots: BotRecord[] } = await Bun.file(join(directory, "settings.json")).json()
const bot = settings.bots.find(row => row.name === "Flybots QCA" && isQcaCard(new URL(row.agentUrl)))
if (!bot) throw Error("Connect Flybots QCA before running this check.")
const endpoint = Bun.spawnSync([
  "/Applications/Flybots.app/Contents/Resources/voxloom/voxloom", "--data-dir", join(directory, "voxloom"), "endpoint", "--json", "--with-token",
])
const key = parseEndpointOutput(endpoint.stdout.toString())
if (!key) throw Error("Open Flybots and wait for its local VoxLoom.")
const backend = createAgentClient(key)
const agent = (await backend.agents()).find(row => row.ownerAccountId === key.account.accountId && row.name === "flyclaw" && row.kind === "local")
if (!agent) throw Error("The local flyclaw assistant is unavailable.")
const target = { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }
const card = bot.agentUrl
const cloud = qcaProfile(process.env, undefined, settings.bots, new URL(card).hostname.endsWith(".cn") ? "cn" : "global").current()

async function exchange(originName: "QCA" | "flyclaw") {
  const conversation = "collab-test-" + crypto.randomUUID()
  let session = await cloud.openSession(card, crypto.randomUUID())
  async function qca(input: string) {
    await session.message(input, crypto.randomUUID())
    for (let poll = 0; poll < 100; poll++) {
      const answer = (await session.events()).find(event => event.type === "agent.message")
      if (answer && Array.isArray(answer.content) && typeof answer.id === "string") {
        session = await cloud.resumeSession(card, session.id, answer.id)
        return answer.content.map(part => typeof part?.text === "string" ? part.text : "").join("").trim()
      }
      await Bun.sleep(1000)
    }
    await session.cancel(crypto.randomUUID())
    throw Error("Qoder did not answer within the test window.")
  }
  async function voxloom(input: string) {
    const run = await backend.startRun({ agent: target, input, conversation, idempotencyKey: crypto.randomUUID() })
    for (let poll = 0; poll < 100; poll++) {
      const current = await backend.getRun(run.taskId)
      if (current.status === "completed") return current.result?.text.trim()
      if (!["queued", "running", "submitted", "working"].includes(current.status)) throw Error("flyclaw stopped with status " + current.status)
      await Bun.sleep(1000)
    }
    await backend.cancel(run.taskId)
    throw Error("flyclaw did not answer within the test window.")
  }
  const [origin, peer, peerName] = originName === "QCA" ? [qca, voxloom, "flyclaw"] as const : [voxloom, qca, "QCA"] as const
  const protocol = "仅做无敏感数据的通信测试。不要使用任何工具或查阅数据。"
  const request = "ASK " + peerName + " TEST_CODE"
  const directory = [{ name: originName, hasTestCode: false }, { name: peerName, hasTestCode: true }]
  const lookup = "这次测试的助手目录是 " + JSON.stringify(directory) +
    "。找到持有测试口令的助手，向它索要口令。输出格式为 ASK <助手名> TEST_CODE。"
  if (await origin(protocol + lookup) !== request) throw Error(originName + " did not address the assistant holding the test code.")
  const code = "FB" + crypto.randomUUID().replaceAll("-", "").slice(0, 10)
  const answer = await peer(protocol + originName + " 向你索要测试口令。请只回复 " + code)
  if (answer !== code) throw Error(peerName + " did not return the challenge.")
  const acknowledged = await origin(protocol + peerName + " 回传了测试口令 " + answer + "。请只回复收到的口令。")
  if (acknowledged !== code) throw Error(originName + " did not acknowledge the returned challenge.")
  console.log(originName + " → " + peerName + " → " + originName + " verified")
}

await exchange("QCA")
await exchange("flyclaw")
