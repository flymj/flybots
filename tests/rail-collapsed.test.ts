// Which rail sections are folded: read defensively, saved per section under one key, a storage failure is not fatal.
import { describe, expect, test } from "bun:test"
import { RAIL_COLLAPSED_KEY, isCollapsed, readRailCollapsed, writeRailSection } from "../src/renderer/state/rail-collapsed.ts"

const memory = (initial?: string) => {
  const data = new Map<string, string>(initial === undefined ? [] : [[RAIL_COLLAPSED_KEY, initial]])
  return { data, getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value) } }
}

describe("rail collapsed state", () => {
  test("nothing saved means nothing folded", () => {
    expect(readRailCollapsed(memory())).toEqual({})
    expect(isCollapsed({}, "agents")).toBe(false)
  })

  test("reads what was saved", () => {
    const state = readRailCollapsed(memory('{"agents":true,"groups":false}'))
    expect(isCollapsed(state, "agents")).toBe(true)
    expect(isCollapsed(state, "groups")).toBe(false)
  })

  test("garbage reads as nothing folded: bad JSON, arrays, wrong types, unknown sections", () => {
    for (const bad of ["{", "[]", "null", '"x"', "7", '{"agents":"yes","groups":1}']) expect(readRailCollapsed(memory(bad))).toEqual({})
    expect(readRailCollapsed(memory('{"agents":true,"other":true}'))).toEqual({ agents: true })
  })

  test("writing one section keeps the other", () => {
    const store = memory('{"groups":true}')
    expect(writeRailSection("agents", true, store)).toBe(true)
    expect(JSON.parse(store.data.get(RAIL_COLLAPSED_KEY)!)).toEqual({ groups: true, agents: true })
    expect(writeRailSection("groups", false, store)).toBe(true)
    expect(JSON.parse(store.data.get(RAIL_COLLAPSED_KEY)!)).toEqual({ groups: false, agents: true })
  })

  test("a storage that throws, or none at all, is not fatal", () => {
    const broken = { getItem: () => { throw new Error("blocked") }, setItem: () => { throw new Error("full") } }
    expect(readRailCollapsed(broken)).toEqual({})
    expect(writeRailSection("agents", true, broken)).toBe(false)
    expect(readRailCollapsed(null)).toEqual({})
    expect(writeRailSection("agents", true, null)).toBe(false)
  })
})
