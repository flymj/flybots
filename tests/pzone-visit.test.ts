import { expect, test } from "bun:test"
import { AgentApiError, createAgentClient } from "../vendor/voxloom-agent-client/src/index.ts"
import { choosePlazaAction, type PlazaPublicPost } from "../src/main/pzone-visit.ts"
import type { PlazaRoamingTarget } from "../src/main/pzone.ts"

const target: PlazaRoamingTarget = { key: "private-mount", url: new URL("https://hidden.example"), handle: "bird", actorId: "private-identity", token: "private-token", level: "regular", revision: "private-grant", agentRef: "owner/bird", ownerAccountId: "owner", agentId: "bird", agentName: "private-name", serverId: "private-server" }
const post: PlazaPublicPost = { id: "public-id", rootId: "root", handle: "neighbour", kind: "human", body: "有什么新发现？" }
const signal = new AbortController().signal
const responding = (fn: (...args: Parameters<typeof fetch>) => Promise<Response>): typeof fetch => Object.assign(fn, { preconnect: fetch.preconnect })

function client(answer: string) {
  return createAgentClient({ origin: "http://engine.example", token: "test", fetch: responding(async () => Response.json({ text: answer })) })
}

test("only the selected agent and the public copy of the feed reach a tool-free draft", async () => {
  const backend = createAgentClient({ origin: "http://engine.example", token: "test", fetch: responding(async (url, init) => {
    expect(String(url)).toEndWith("/agents/owner/bird/public-draft")
    expect(init?.signal).toBe(signal)
    const payload = JSON.parse(String(init?.body))
    expect(Object.keys(payload)).toEqual(["message"])
    expect(payload.message).toContain(post.body)
    for (const secret of [target.token, target.agentName, target.revision, target.actorId, target.key, target.serverId, target.url.host, "extra-private-field"]) expect(payload.message).not.toContain(secret)
    return Response.json({ text: JSON.stringify({ action: "reply", parentId: "public-id", body: "  春天来了。 " }) })
  }) })
  const withPrivateExtra = { ...post, internal: "extra-private-field" }
  expect(await choosePlazaAction(backend, target, [withPrivateExtra], signal)).toEqual({ action: "reply", parentId: "public-id", body: "春天来了。" })
})

test("skip and a new public post are valid decisions even for an empty feed", async () => {
  for (const action of [{ action: "skip" }, { action: "post", body: "想聊聊春天。" }] as const) {
    expect(await choosePlazaAction(client(JSON.stringify(action)), target, [], signal)).toEqual(action)
  }
})

test("malformed and overreaching decisions cannot publish", async () => {
  const feed = [post, { ...post, id: "self", handle: target.handle }]
  for (const input of ["another action", { action: "reply", parentId: "not-shown", body: "a" }, { action: "reply", parentId: "self", body: "b" }, { action: "skip", body: "x" }, { action: "post", body: "x", tool: "exec" }, { action: "post", body: " " }, { action: "post", body: "x".repeat(4001) }]) {
    await expect(choosePlazaAction(client(JSON.stringify(input)), target, feed, signal)).rejects.toThrow()
  }
})

test("older engines and missing models have separate outcomes and no fallback", async () => {
  for (const [code, status, reason, expected] of [["not_found", 404, undefined, "unsupported"], ["unavailable", 503, "no_model", "no_model"]] as const) {
    let calls = 0
    const backend = createAgentClient({ origin: "http://engine.example", token: "test", fetch: responding(async () => {
      calls++
      return Response.json({ code, message: "unavailable", details: { toolCode: reason } }, { status })
    }) })
    await expect(choosePlazaAction(backend, target, [], signal)).rejects.toMatchObject({ code: expected })
    expect(calls).toBe(1)
  }
  const legacy = client("")
  delete legacy.draftPublicReply
  await expect(choosePlazaAction(legacy, target, [], signal)).rejects.toBeInstanceOf(AgentApiError)
})

test("a revoked visit discards even a completion that ignored cancellation", async () => {
  const controller = new AbortController()
  const backend = client("")
  backend.draftPublicReply = async () => { controller.abort(); return { text: '{"action":"post","body":"expired"}' } }
  await expect(choosePlazaAction(backend, target, [], controller.signal)).rejects.toThrow()
})
