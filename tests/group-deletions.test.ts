import { expect, test } from "bun:test"
import type { Result } from "../src/shared/model.ts"
import { GroupDeletions } from "../src/renderer/state/group-deletions.ts"

test("a pending deletion stays exclusive and its refusal follows the originating room", async () => {
  const deletions = new GroupDeletions()
  const response = Promise.withResolvers<Result<unknown>>()
  const first = deletions.run("A", () => response.promise)
  expect(deletions.get("B")).toBeUndefined()
  expect(deletions.get("A")).toEqual({ status: "pending" })
  let duplicateSent = false
  expect(await deletions.run("A", async () => {
    duplicateSent = true
    return { ok: true, value: null }
  })).toBe(false)
  expect(duplicateSent).toBe(false)

  response.resolve({ ok: false, error: { code: "offline", message: "The home is away." } })
  expect(await first).toBe(false)
  expect(deletions.get("B")).toBeUndefined()
  expect(deletions.get("A")).toEqual({ status: "failed", reason: "The home is away." })
  expect(await deletions.run("A", async () => ({ ok: true, value: null }))).toBe(true)
  expect(deletions.get("A")).toBeUndefined()
})

test("a disconnected bridge leaves a retryable room-specific failure", async () => {
  const deletions = new GroupDeletions()
  expect(await deletions.run("A", async () => { throw new Error("bridge disconnected") })).toBe(false)
  expect(deletions.get("A")).toEqual({ status: "failed", reason: "Flybots could not reach the group service." })
})
