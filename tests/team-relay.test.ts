// Carrying a team's requests to the person's own engine: only what that engine has open is served, and what the team closed is closed here.
import { afterEach, expect, test } from "bun:test"
import { AgentApiError, type AgentBackend, type TeamRelayMessage } from "../vendor/voxloom-agent-client/src/index.ts"
import { TeamRelayClient } from "../src/main/team-relay.ts"
import { waitFor } from "./helpers.ts"

const stops: Array<() => void> = []
afterEach(() => { for (const stop of stops.splice(0)) stop() })
const SERVER = "22222222-2222-4222-8222-222222222222"

test("requests go to the own engine and its refusal goes back; signing out ends the stream", async () => {
  const away = [{ serverId: SERVER, teamId: "tm_1", agentId: "a1" }, { serverId: SERVER, teamId: "tm_gone", agentId: "a2" }, { serverId: "other", teamId: "tm_1", agentId: "a3" }]
  const streams: string[][] = [], answers: unknown[] = [], closed: string[] = [], asked: unknown[] = []
  let push: (message: TeamRelayMessage) => void = () => undefined
  const there = {
    listTeams: async () => [{ teamId: "tm_1", bots: [{ yours: true, remote: "online", agentId: "a1" }] }],
    answerTeamRelay: async (requestId: string, answer: object) => { answers.push({ requestId, ...answer }) },
    async *teamRelay(agents: string[], { signal }: { signal: AbortSignal }) {
      streams.push(agents)
      const queue: TeamRelayMessage[] = [{ type: "ready" }]
      let wake = (): void => undefined
      push = (message) => { queue.push(message); wake() }
      signal.addEventListener("abort", () => wake())
      while (!signal.aborted) { const next = queue.shift(); if (next !== undefined) yield next; else await new Promise<void>((done) => { wake = done }) }
      streams.push(["ended"])
    },
  }
  const own = {
    awayTeamBots: async () => away,
    closeAwayTeamBot: async (ref: { teamId: string }) => { closed.push(ref.teamId); away.splice(away.findIndex((bot) => bot.teamId === ref.teamId), 1) },
    awayTeamBotRpc: async (ref: unknown, input: { request: { method: string } }) => { asked.push(ref); if (input.request.method === "CancelTask") throw new AgentApiError("not_granted", "raw", 403, "budget_exceeded"); return Response.json({ result: 1 }) },
  }
  const visit: { current: unknown } = { current: { token: "t", record: { id: "visit-1", serverId: SERVER } } }
  const relay = new TeamRelayClient({ registry: { call: async (id: string, fn: (backend: AgentBackend) => Promise<unknown>) => await fn((id === "voxloom" ? own : there) as unknown as AgentBackend) } as never, home: () => "voxloom", visit: visit as never, checkMs: 20 })
  stops.push(() => relay.stop())
  relay.start()
  await waitFor(() => closed.length === 1)
  expect(closed).toEqual(["tm_gone"])
  await waitFor(() => streams.some((agents) => agents.join() === "a1"))
  expect(streams[0]).toEqual(["a1", "a2"])
  const request = (requestId: string, method: string): TeamRelayMessage => ({ type: "request", requestId, teamId: "tm_1", agentId: "a1", caller: { accountId: "x", name: "X", teamName: "T" }, request: { method } })
  push(request("r1", "SendMessage")); push(request("r2", "CancelTask"))
  await waitFor(() => answers.length === 2)
  expect(answers).toEqual([{ requestId: "r1", status: 200, body: '{"result":1}' }, { requestId: "r2", status: 502, body: "budget_exceeded" }])
  expect(asked[0]).toEqual({ serverId: SERVER, teamId: "tm_1", agentId: "a1" })
  visit.current = undefined
  await relay.check()
  await waitFor(() => streams.filter((agents) => agents.join() === "ended").length === 2)
})
