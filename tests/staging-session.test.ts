import { expect, test } from "bun:test"
import type { StageResultView, StagedView } from "../src/shared/attachments.ts"
import type { Result } from "../src/shared/model.ts"
import { StagingOwnership, StagingSession } from "../src/renderer/state/staging-session.ts"

const ok = <T>(value: T): Result<T> => ({ ok: true, value })
const staged = (handle: string): StagedView => ({ handle, name: `${handle}.png`, size: 256, kind: "image", typeWords: "PNG image", private: false })
const added = (files: StagedView[], problems: string[] = []) => ok<StageResultView>({ staged: files, problems })
const handles = (session: StagingSession) => session.snapshot().staged.map(file => file.handle)

function fixture() {
  const held = new Map<string, { scope: string; file: StagedView }>()
  const removed: string[] = []
  const lists: string[] = []
  const ownership = new StagingOwnership()
  const bridge = {
    attachList: async (scope: string) => {
      lists.push(scope)
      return ok([...held.values()].filter(row => row.scope === scope).map(row => row.file))
    },
    attachRemove: async (handle: string) => {
      removed.push(handle)
      held.delete(handle)
      return ok(null)
    },
    attachPrivate: async (handle: string, value: boolean) => ok({ ...held.get(handle)!.file, private: value }),
  }
  const put = (scope: string, file: StagedView) => held.set(file.handle, { scope, file })
  return { bridge, lists, removed, ownership, put, held }
}

test("a retired add releases its own handles before a reopened room lists them", async () => {
  const { bridge, ownership, lists, removed, put } = fixture()
  const old = new StagingSession("run:A", bridge, ownership)
  const deferred = Promise.withResolvers<Result<StageResultView>>()
  const pending = old.stage(scope => {
    expect(scope).toBe("run:A")
    return deferred.promise
  })
  old.close()
  const other = new StagingSession("run:B", bridge, ownership)
  const forB = staged("B")
  put("run:B", forB)
  await other.load()

  const reopened = new StagingSession("run:A", bridge, ownership)
  const restore = reopened.load()
  await Promise.resolve()
  expect(lists).toEqual(["run:B"])
  expect(reopened.snapshot().busy).toBe(false)
  const late = staged("old-A")
  const current = staged("new-A")
  put("run:A", late)
  put("run:A", current)
  await reopened.stage(async () => added([current]))
  deferred.resolve(added([late], ["old scope failure"]))
  await Promise.all([pending, restore])

  expect(handles(other)).toEqual(["B"])
  expect(handles(reopened)).toEqual(["new-A"])
  expect(reopened.snapshot().problems).toEqual([])
  expect(removed).toEqual(["old-A"])
})

test("a delayed list cannot erase new files, restore removed ones, or release another scope", async () => {
  const { bridge, ownership, removed, put } = fixture()
  const prior = staged("old-A")
  const newlyAdded = staged("new-A")
  const listed = Promise.withResolvers<Result<StagedView[]>>()
  put("run:A", prior)
  const session = new StagingSession("run:A", { ...bridge, attachList: () => listed.promise }, ownership)
  const loading = session.load()
  await session.stage(async () => added([prior, newlyAdded]))
  session.remove(prior.handle)
  listed.resolve(ok([prior]))
  await loading
  expect(handles(session)).toEqual(["new-A"])
  expect(removed).toEqual(["old-A"])
})

test("finishing one attachment request does not clear another request's busy state", async () => {
  const { bridge, ownership } = fixture()
  const session = new StagingSession("run:A", bridge, ownership)
  const slow = Promise.withResolvers<Result<StageResultView>>()
  const first = session.stage(() => slow.promise)
  await session.stage(async () => added([staged("second")]))
  expect(session.snapshot().busy).toBe(true)
  slow.resolve(added([staged("first")]))
  await first
  expect(session.snapshot().busy).toBe(false)
  expect(handles(session)).toEqual(["second", "first"])
})

test("an accepted send removes only submitted handles and leaves new files and problems", async () => {
  const { bridge, ownership, removed } = fixture()
  const session = new StagingSession("run:A", bridge, ownership)
  const earlier = staged("submitted")
  await session.stage(async () => added([earlier]))
  const response = Promise.withResolvers<boolean>()
  const sending = session.submit([earlier], () => response.promise)
  await session.stage(async () => added([staged("added-during-send")], ["A file could not be read."]))
  response.resolve(true)
  expect(await sending).toBe(true)
  expect(handles(session)).toEqual(["added-during-send"])
  expect(session.snapshot().problems).toEqual(["A file could not be read."])
  expect(removed).toEqual([])
})

test("run files stay reserved across a switch until the original send settles", async () => {
  const { bridge, ownership, removed, put } = fixture()
  const file = staged("sending-A")
  const unsent = staged("unsent-A")
  const original = new StagingSession("run:A", bridge, ownership)
  put("run:A", file)
  put("run:A", unsent)
  await original.load()
  const response = Promise.withResolvers<boolean>()
  const sending = original.submit([file], () => response.promise)
  original.close()
  expect(removed).toEqual(["unsent-A"])
  const returned = new StagingSession("run:A", bridge, ownership)
  await returned.load()
  expect(handles(returned)).toEqual([])
  response.resolve(false)
  expect(await sending).toBe(false)
  expect(removed).toEqual(["unsent-A", "sending-A"])
  expect(handles(returned)).toEqual([])
})

test("a refusal in the current run leaves its files available for retry", async () => {
  const { bridge, ownership, removed } = fixture()
  const session = new StagingSession("run:A", bridge, ownership)
  const file = staged("retain")
  await session.stage(async () => added([file]))
  expect(await session.submit([file], async () => false)).toBe(false)
  expect(handles(session)).toEqual(["retain"])
  expect(removed).toEqual([])
  expect(await session.submit([file], async () => true)).toBe(true)
  expect(handles(session)).toEqual([])
})

test("group retry handles stay out of the composer even if discarded while a list is pending", async () => {
  const { bridge, ownership, removed, put } = fixture()
  const file = staged("failed-post")
  put("group:A", file)
  let excluded = new Set([file.handle])
  const delayed = Promise.withResolvers<Result<StagedView[]>>()
  const session = new StagingSession("group:A", { ...bridge, attachList: () => delayed.promise }, ownership, () => excluded)
  const loading = session.load()
  await bridge.attachRemove(file.handle)
  excluded = new Set()
  delayed.resolve(ok([file]))
  await loading
  expect(handles(session)).toEqual([])
  session.close()
  expect(removed).toEqual(["failed-post"])
})

test("neither the message nor its file leaves while adding or confirming file privacy", async () => {
  const { bridge, ownership } = fixture()
  const privacy = Promise.withResolvers<Result<StagedView>>()
  const session = new StagingSession("group:A", { ...bridge, attachPrivate: () => privacy.promise }, ownership)
  const adding = Promise.withResolvers<Result<StageResultView>>()
  const work = session.stage(() => adding.promise)
  let calls = 0
  const deliver = async () => { calls++; return true }
  expect(await session.submit([], deliver)).toBe(false)
  const file = staged("confidential")
  adding.resolve(added([file]))
  await work
  const changing = session.setPrivate(file.handle, true)
  expect(session.snapshot().busy).toBe(true)
  await session.stage(async () => added([]))
  expect(session.snapshot().busy).toBe(true)
  expect(await session.submit([file], deliver)).toBe(false)
  expect(calls).toBe(0)
  privacy.resolve(ok({ ...file, private: true }))
  await changing
  expect(session.snapshot().busy).toBe(false)
  expect(session.snapshot().staged[0]?.private).toBe(true)
  expect(await session.submit(session.snapshot().staged, deliver)).toBe(true)
  expect(calls).toBe(1)
})
