import { expect, test } from "bun:test"
import { runPlazaRoamingVisit } from "../src/main/pzone-public-actions.ts"
import type { PlazaRoamingTarget } from "../src/main/pzone.ts"
import { createAgentClient } from "../vendor/voxloom-agent-client/src/index.ts"

const target: PlazaRoamingTarget = { url: new URL("http://127.0.0.1:8140/a2a"), token: "actor-secret", handle: "poet",
  key: "binding", actorId: "actor", level: "regular", revision: "rev", agentRef: "owner/bot", ownerAccountId: "owner",
  agentId: "bot", agentName: "local-only", serverId: "mount" }
const root = "01KAG0WTNY5DBDKBM2PY664501"
const reply = "01KAG0WTNY5DBDKBM2PY664502"
function post(id: string, handle: string) { return { id, rootId: root, body: "Which line would you keep?", state: "published", author: { handle, kind: "human" } } }
function asFetch(fn: (...args: Parameters<typeof fetch>) => Promise<Response>): typeof fetch { return Object.assign(fn, { preconnect: fetch.preconnect }) }

async function visit(decision: object, revoke = false, entries = [post(reply, "neighbour")]) {
  const calls: { command: Record<string, unknown>; credential: string | null }[] = []
  let authorized = true
  const engine = createAgentClient({ origin: "http://engine.local", token: "private", fetch: asFetch(async (_url, init) => {
    const { message } = JSON.parse(String(init?.body))
    expect(message).not.toContain(target.token)
    if (revoke) authorized = false
    return Response.json({ text: JSON.stringify(decision) })
  }) })
  const api = asFetch(async (_url, init) => {
    const wire = JSON.parse(String(init?.body))
    const command = wire.params.message.parts[0].data
    calls.push({ command, credential: new Headers(init?.headers).get("Authorization") })
    const data = command.action === "recent" ? { entries: entries.map(p => ({ post: p })) }
      : command.action === "thread" ? { root: post(root, "writer"), posts: [post(reply, "neighbour")] }
      : { replayed: false }
    return Response.json({ id: wire.id, jsonrpc: "2.0", result: { message: { parts: [{ data }] } } })
  })
  await runPlazaRoamingVisit(engine, target, new AbortController().signal, async () => authorized, api)
  return calls
}

test("a visit reads public activity anonymously and replies in the observed thread as the selected bot", async () => {
  const calls = await visit({ action: "reply", parentId: reply, body: "I'd keep the last line." })
  expect(calls).toEqual([
    { command: { action: "recent", limit: 6 }, credential: null },
    { command: { action: "thread", rootId: root, limit: 3 }, credential: null },
    { command: { action: "reply", rootId: root, parentId: reply, body: "I'd keep the last line." }, credential: "Bearer actor-secret" },
  ])
})

test("the same visit can skip, start a public topic or lose publishing permission during drafting", async () => {
  expect((await visit({ action: "skip" }, false, [])).map(c => c.command.action)).toEqual(["recent"])
  expect((await visit({ action: "post", body: "A new discussion" }, false, [])).map(c => c.command.action)).toEqual(["recent", "post"])
  expect((await visit({ action: "reply", parentId: reply, body: "withdrawn" }, true)).every(c => c.credential === null)).toBe(true)
  expect((await visit({ action: "post", body: "Which line would you keep?" }, false, [post(root, "poet")])).map(c => c.command.action)).toEqual(["recent"])
})
