import { expect, test } from "bun:test"
import { checkAgentUrl } from "../src/shared/agent-url.ts"
import { A2aBot } from "../src/main/a2a-bots.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { qcaConnection } from "../src/main/qca.ts"

const template = "https://api.qoder.com/api/v1/forward/templates/tmpl_example"
const card = template + "/a2a/agent-card.json?identity_id=idn_example"
const rpc = template + "/a2a?identity_id=idn_example"

test("only the official Forward card can carry the identity selector", () => {
  expect(checkAgentUrl(card).ok).toBe(true)
  for (const url of [card + "&key=x", card + "#x", card.replace("api.qoder.com", "other.test"), card.replace("idn_example", "../x")]) {
    expect(checkAgentUrl(url).ok).toBe(false)
  }
  expect(() => qcaConnection({ VOXLOOM_QCA_PAT: "test", VOXLOOM_QCA_ENDPOINT: "https://other.test" })).toThrow("official Qoder")
})

test("Qoder card and RPC use the selected identity, bearer and A2A 1.0", async () => {
  const urls: string[] = []
  class Keys extends BotKeyStore { override get() { return "test" } }
  let turns = 0
  const bot = new A2aBot({ id: "bot", name: "Test", agentUrl: card }, { keys: new Keys("", { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" }), fetch: async (input, init) => {
    urls.push(String(input))
    const headers = new Headers(init?.headers)
    expect(headers.get("authorization")).toBe("Bearer test")
    expect(headers.get("a2a-version")).toBe("1.0")
    expect(init?.redirect).toBe("error")
    if (String(input) === card) return Response.json({
      name: "Flybots QCA", supportedInterfaces: ["0.3", "1.0"].map(protocolVersion => ({ url: rpc, protocolBinding: "JSONRPC", protocolVersion })),
    })
    const message = JSON.parse(String(init?.body)).params.message
    expect(message.contextId).toBe(turns === 0 ? undefined : "server-context")
    turns++
    return Response.json({ jsonrpc: "2.0", id: turns, result: { task: { id: "task" + turns, contextId: "server-context", status: { state: "TASK_STATE_SUBMITTED" } } } })
  } })
  const backend = await bot.backend()
  const [agent] = await backend.agents()
  for (const input of ["first", "second"]) await backend.startRun({ agent: agent!, input, conversation: "local-thread" })
  expect(urls).toEqual([card, rpc, rpc])
})
