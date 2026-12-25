// The account in the workspace: what its agents, conversations and runs look like, and what crosses the native bridge for them.
import { describe, expect, test } from "bun:test"
import type { AgentInfo, ConversationInfo, ConversationTurn, RunView } from "../vendor/voxloom-agent-client/src/types.ts"
import { mobileAccount, type AccountPlugin } from "../src/mobile/account.ts"
import { accountAsks, accountBotId, accountBots, accountHistory, accountSessions } from "../src/qca-ui/account-runs.ts"
import type { AccountState } from "../src/qca-ui/a2a-model.ts"

const agent = (agentId: string, extra: object = {}): AgentInfo =>
  ({ ownerAccountId: "me", agentId, name: agentId, enabled: true, callable: { submitTask: true }, ...extra }) as unknown as AgentInfo
const run = (taskId: string, extra: object = {}): RunView =>
  ({ taskId, status: "completed", revision: 2, title: taskId, input: `${taskId} with attached notes`, createdAt: 1_000, result: { text: `answer ${taskId}`, completedAt: 2_000 }, ...extra }) as unknown as RunView
const talk = (id: string, agentId: string, extra: object = {}): ConversationInfo =>
  ({ id, agent: { ownerAccountId: "me", agentId }, title: `about ${id}`, runCount: 1, createdAt: 1, lastActivityAt: 5, busy: false, ...extra }) as unknown as ConversationInfo

describe("the account's lists", () => {
  test("only agents a person can talk to are listed, and the same agent id of two owners stays apart", () => {
    const bots = accountBots([agent("a"), agent("b", { enabled: false }), agent("c", { callable: { submitTask: false } }), agent("a", { ownerAccountId: "you" })], "https://x.invalid")
    expect(bots.map(bot => bot.id)).toEqual(["account:me/a", "account:you/a"])
  })

  test("each agent has the main chat the desktop uses; topics can be written to, every other conversation is for reading", () => {
    const rows = accountSessions([agent("a"), agent("b")], [talk("agent.a", "a"), talk("topic.1", "a"), talk("5e1f-old", "a")], new Map())
    expect(rows.map(row => [row.botId, row.id, row.title, row.readOnly])).toEqual([
      ["account:me/a", "agent.a", "Main chat", undefined], ["account:me/a", "topic.1", "about topic.1", undefined],
      ["account:me/a", "5e1f-old", "about 5e1f-old", true], ["account:me/b", "agent.b", "Main chat", undefined],
    ])
  })

  test("a busy conversation shows whether it works or waits for the person", () => {
    const rows = accountSessions([agent("a")], [talk("agent.a", "a", { busy: true }), talk("topic.1", "a", { busy: true })],
      new Map([["agent.a", run("r", { status: "waiting_for_approval" })]]))
    expect(rows.map(row => [row.outcome, row.status])).toEqual([["waiting", "idle"], ["running", "running"]])
  })
})

describe("a conversation read from the server", () => {
  const turn = (item: RunView, extra: object = {}): ConversationTurn => ({ input: `ask ${item.taskId}`, run: item, ...extra }) as ConversationTurn

  test("shows what was typed, without the context sent along, and reading again adds nothing", () => {
    const first = accountHistory("agent.a", [turn(run("r1")), turn(run("r2", { createdAt: 3_000, result: { text: "answer r2", completedAt: 4_000 } }))], [], undefined, 9)
    const messages = first.events.filter(event => event.type.endsWith(".message"))
    expect(messages.map(event => event.text)).toEqual(["ask r1", "answer r1", "ask r2", "answer r2"])
    const held = messages.map(event => ({ id: event.id, role: event.type === "user.message" ? "user" as const : "agent" as const, text: event.text!, at: event.at, streaming: false }))
    const again = accountHistory("agent.a", [turn(run("r1"))], held, undefined, 10)
    expect(again.events.filter(event => event.type.endsWith(".message"))).toEqual([])
    expect(again.latest?.taskId).toBe("r1")
  })

  test("follow-ups and other agents' answers keep their place; a silent background turn is left out", () => {
    const { events } = accountHistory("agent.a", [
      turn(run("r1", { peerReplies: [{ callId: "c", at: 1_600, text: "Peer says", agent: { name: "Scout" } }] }), { steers: [{ id: "s", at: 1_500, text: "Also this" }] }),
      turn(run("r2", { outcomeKind: "silent" }), { origin: "routine", input: "" }),
    ], [], undefined, 9)
    expect(events.filter(event => event.type.endsWith(".message")).map(event => event.text)).toEqual(["ask r1", "Also this", "**Scout**\n\nPeer says", "answer r1"])
  })

  test("the newest turn has the last word, also when nothing else is new", () => {
    const { events } = accountHistory("agent.a", [turn(run("r1", { status: "failed", result: null, failure: { modelFailureLine: "The key was refused." } }))], [], undefined, 9)
    expect(events.at(-1)).toMatchObject({ type: "session.status_idle", stopReason: "error", text: "The key was refused." })
  })
})

describe("what waits for the person", () => {
  const change = { changeId: "c1", state: "pending", expiresAt: 100, digest: "d", summary: "Rename the agent", items: [{ label: "Name", before: "A", after: "B" }] }

  test("a change is decided by its digest and shown once", () => {
    const asks = accountAsks(run("r", { status: "waiting_for_approval", changes: [change], selfApprovals: [{ approvalId: "c1", state: "pending" }] }), 50)
    expect(asks).toEqual([{ id: "c1", runId: "r", title: "Rename the agent", lines: ["Name: A → B"], digest: "d" }])
    expect(accountAsks(run("r", { changes: [change] }), 200)).toEqual([])
  })

  test("a change that needs a key, or another machine, is approved on a computer", () => {
    expect(accountAsks(run("r", { changes: [{ ...change, fields: [{ name: "apiKey", label: "API key" }] }] }), 50)[0]?.elsewhere).toContain("computer")
    expect(accountAsks(run("r", { changes: [{ ...change, placement: "Office" }] }), 50)[0]?.elsewhere).toContain("computer")
  })

  test("a host approval quotes its own revision, a runtime one the run's", () => {
    const asks = accountAsks(run("r", {
      status: "waiting_for_approval", revision: 7,
      mcpApprovals: [{ approvalId: "m", kind: "mcp_tool", tool: "send", serverId: "mail", argsSummary: "to: Li", revision: 3 }],
      approvals: [{ approvalId: "p", targetSummary: "Run a command", effectSummary: "rm build" }],
    }), 0)
    expect(asks.map(ask => [ask.id, ask.revision, ask.lines])).toEqual([["m", 3, ["to: Li"]], ["p", 7, ["rm build"]]])
  })
})

describe("the account over the native bridge", () => {
  type Sent = { method: string; path: string; body?: string }
  function fake(answer: (sent: Sent) => { status: number; body: unknown } | Error, state: AccountState = { state: "signed_in", server: "Study", username: "mei" }) {
    const sent: (Sent & Record<string, unknown>)[] = []
    const plugin = {
      accountState: async () => state,
      a2aRequest: async (input: Sent) => {
        sent.push({ ...input })
        const result = answer(input)
        if (result instanceof Error) throw result
        return { status: result.status, headers: { "content-type": "application/json" }, bodyBase64: Buffer.from(JSON.stringify(result.body)).toString("base64") }
      },
    } as unknown as AccountPlugin
    return { sent, account: mobileAccount(plugin) }
  }
  const lists = (sent: Sent) => ({ status: 200, body: sent.path === "/agents" ? { agents: [agent("a")] } : { conversations: [talk("topic.1", "a")] } })

  test("requests carry a path and a body, never an address or a credential", async () => {
    const { sent, account } = fake(sent => sent.method === "POST" ? { status: 200, body: { run: run("r1") } } : lists(sent))
    const view = await account.view()
    expect(view).toMatchObject({ state: "signed_in", bots: [{ id: "account:me/a", kind: "account", state: "ready" }] })
    expect(view.sessions?.map(row => row.id)).toEqual(["agent.a", "topic.1"])
    const backend = account.backend(accountBotId(agent("a")))
    expect((await backend.agents()).map(item => item.agentId)).toEqual(["a"])
    await backend.startRun({ agent: { ownerAccountId: "me", agentId: "a" }, input: "hi", conversation: "agent.a", idempotencyKey: "k" })
    expect(sent.at(-1)).toMatchObject({ botId: "account", method: "POST", path: "/runs" })
    expect(JSON.parse(sent.at(-1)!.body!)).toMatchObject({ input: "hi", conversation: "agent.a", context: [{ kind: "note" }] })
    expect(JSON.stringify(sent)).not.toMatch(/account\.invalid|bearer|authorization/iu)
  })

  test("a sign-in that ended keeps the agents on screen and asks to sign in again", async () => {
    let ended = false
    const { account } = fake(sent => ended ? { status: 401, body: { code: "unauthorized", message: "no" } } : lists(sent))
    await account.view()
    ended = true
    expect(await account.view()).toMatchObject({ state: "expired", bots: [{ state: "invalid" }] })
    await expect(account.backend("account:me/a").conversationRuns!("agent.a", { limit: 1 })).rejects.toMatchObject({ status: 401, message: "Your sign-in on this device has ended. Sign in again." })
  })

  test("a server out of reach is a problem with the native side's words, not a sign-out", async () => {
    let down = false
    const { account } = fake(sent => down ? Object.assign(new Error("Could not reach the server."), { code: "unavailable" }) : lists(sent))
    await account.view()
    down = true
    const view = await account.view()
    expect(view).toMatchObject({ state: "signed_in", problem: "Could not reach the server.", bots: [{ state: "unreachable" }] })
    expect(view.sessions).toBeUndefined()
  })

  test("signed out, nothing is asked of any server", async () => {
    const { sent, account } = fake(lists, { state: "signed_out" })
    expect(await account.view()).toEqual({ state: "signed_out", bots: [], sessions: [] })
    expect(sent).toEqual([])
  })
})
