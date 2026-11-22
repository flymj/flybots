import { expect, test } from "bun:test"
import { openForwardSession, resumeForwardSession } from "../vendor/voxloom-agent-client/src/index.ts"

test("Forward follow-ups and retried tool results stay in the originating session", async () => {
  const session = { id: "sess_one", identity_id: "idn_me", template: { id: "tmpl_peer" } }
  const calls: Array<{ path: string; body?: unknown; submission: string }> = []
  let attempt = 0
  let event = { session_id: "sess_other", id: "evt_one", type: "agent.custom_tool_use", name: "ask_peer" }
  const handle = await openForwardSession(async (path, init) => {
    if (path === "/sessions") return session
    if (!init) return { data: [event] }
    calls.push({ path, ...init })
    if (attempt++ === 0) throw Error("offline")
    return {}
  }, "idn_me", "tmpl_peer", "create")
  await expect(handle.events()).rejects.toThrow("unexpected session")
  await expect(handle.result("evt_one", "ask_peer", "answer")).rejects.toThrow("not pending")
  event = { ...event, session_id: session.id }
  await handle.events()
  await expect(handle.result("evt_one", "other_tool", "answer")).rejects.toThrow("not pending")
  await expect(handle.result("evt_one", "ask_peer", "answer")).rejects.toThrow("offline")
  await handle.result("evt_one", "ask_peer", "answer")
  expect(calls[1]).toEqual(calls[0])
  expect(calls[1]?.path).toBe("/sessions/sess_one/events")
  await expect(handle.result("evt_one", "ask_peer", "answer")).rejects.toThrow("not pending")
  event = { ...event, id: "evt_two" }
  await handle.events()
  await handle.result("evt_two", "ask_peer", "follow-up")
  expect(calls[2]?.submission).not.toBe(calls[1]?.submission)
})

test("concurrent delivery for one Qoder tool call sends one result", async () => {
  const delivery = Promise.withResolvers<Record<string, unknown>>()
  let writes = 0
  const handle = await openForwardSession(async (path, init) => {
    if (path === "/sessions") return { id: "sess_one", identity_id: "idn_me", template: { id: "tmpl_peer" } }
    if (!init) return { data: [{ session_id: "sess_one", id: "evt_one", type: "agent.custom_tool_use", name: "ask_peer" }] }
    writes++
    return delivery.promise
  }, "idn_me", "tmpl_peer", "create")
  await handle.events()
  const result = handle.result("evt_one", "ask_peer", "answer")
  const duplicate = handle.result("evt_one", "ask_peer", "answer")
  await expect(handle.result("evt_one", "ask_peer", "another answer")).rejects.toThrow("different result")
  delivery.resolve({})
  await Promise.all([result, duplicate])
  expect(writes).toBe(1)
})

test("a Forward checkpoint resumes only the recorded session and cancels that session", async () => {
  const actions: string[] = []
  const request: Parameters<typeof resumeForwardSession>[0] = async path => {
    actions.push(path)
    if (path.startsWith("/sessions/sess_one/events?")) return { data: [
      { session_id: "sess_one", id: "evt_done", type: "agent.message" },
      { session_id: "sess_one", id: "evt_next", type: "agent.custom_tool_use", name: "ask_peer" },
    ] }
    return { id: "sess_one", identity_id: "idn_me", template: { id: "tmpl_peer" } }
  }
  await expect(resumeForwardSession(request, "idn_me", "tmpl_other", "sess_one")).rejects.toThrow("unexpected identity or template")
  await expect(resumeForwardSession(request, "idn_me", "tmpl_peer", "sess_other")).rejects.toThrow("unexpected identity or template")
  const handle = await resumeForwardSession(request, "idn_me", "tmpl_peer", "sess_one", "evt_done")
  expect((await handle.events()).map(event => event.id)).toEqual(["evt_next"])
  expect(actions.at(-1)).toContain("after_id=evt_done")
  await handle.cancel("cancel-once")
  expect(actions.at(-1)).toBe("/sessions/sess_one/cancel")
})
