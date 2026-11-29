import { expect, test } from "bun:test"
import type { AgentView, Result } from "../src/shared/model.ts"
import { AgentLists } from "../src/renderer/state/agent-lists.ts"

const ok = (value: AgentView[] = []): Result<AgentView[]> => ({ ok: true, value })

test("simultaneous focus and account hint share a Bot read before IPC starts", async () => {
  const calls: string[] = []
  const published: string[] = []
  const lists = new AgentLists(async id => { calls.push(id); return ok() }, id => published.push(id))
  const focus = lists.read("A")
  const hint = lists.read("A", false, true)
  await Promise.all([focus, hint])
  expect(focus).toBe(hint)
  expect(calls).toEqual(["A"])
  expect(published).toEqual(["A"])
})

test("a later invalidation gets one fresh trailing read and another Bot does not wait", async () => {
  const initial = Promise.withResolvers<Result<AgentView[]>>()
  const calls: string[] = []
  let first = true
  const lists = new AgentLists(async id => {
    calls.push(id)
    if (id === "A" && first) {
      first = false
      return initial.promise
    }
    return ok()
  }, () => {})
  const oldA = lists.read("A")
  await Promise.resolve()
  const refreshedA = lists.read("A", true, true)
  const anotherInvalidation = lists.read("A", false, true)
  expect(refreshedA).toBe(anotherInvalidation)
  await lists.read("B")
  expect(calls).toEqual(["A", "B"])
  initial.resolve(ok())
  await Promise.all([oldA, refreshedA])
  expect(calls).toEqual(["A", "B", "A"])
})

test("a reported refusal stays attributed to its Bot and a retry can succeed", async () => {
  let connected = false
  const published: Array<{ id: string; ok: boolean }> = []
  const lists = new AgentLists(async () => {
    if (!connected) throw Error("Fixture IPC failure")
    return ok()
  }, (id, result) => published.push({ id, ok: result.ok }))
  expect((await lists.read("A", true)).ok).toBe(false)
  connected = true
  expect((await lists.read("A", true)).ok).toBe(true)
  expect(published).toEqual([{ id: "A", ok: false }, { id: "A", ok: true }])
})
