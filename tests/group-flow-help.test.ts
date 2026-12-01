// The help of the free-conversation control: closed by default, a toggle, Escape closes, opens by itself once when the switch is first turned on.
import { describe, expect, test } from "bun:test"
import { flowHelp, flowHelpReducer, type FlowHelpAction } from "../src/renderer/state/flow-help.ts"

const run = (...actions: FlowHelpAction[]) => actions.reduce(flowHelpReducer, flowHelp())

describe("flow help state", () => {
  test("closed by default; '?' toggles it open and closed", () => {
    expect(flowHelp().open).toBe(false)
    expect(run({ type: "toggle" }).open).toBe(true)
    expect(run({ type: "toggle" }, { type: "toggle" }).open).toBe(false)
  })

  test("Escape (close) closes it and does nothing when it is closed", () => {
    expect(run({ type: "toggle" }, { type: "close" }).open).toBe(false)
    const closed = flowHelp()
    expect(flowHelpReducer(closed, { type: "close" })).toBe(closed)
  })

  test("turning free conversation on opens the help the first time only", () => {
    const first = run({ type: "free", on: true })
    expect(first.open).toBe(true)
    const dismissed = flowHelpReducer(first, { type: "close" })
    expect(dismissed.open).toBe(false)
    // Off and on again: it does not come back by itself.
    expect(flowHelpReducer(flowHelpReducer(dismissed, { type: "free", on: false }), { type: "free", on: true }).open).toBe(false)
  })

  test("turning it off first does not use up the one automatic opening", () => {
    expect(run({ type: "free", on: false }).open).toBe(false)
    expect(run({ type: "free", on: false }, { type: "free", on: true }).open).toBe(true)
  })

  test("a help the person opened by hand before still counts the first enabling as the automatic one", () => {
    const state = run({ type: "toggle" }, { type: "toggle" }, { type: "free", on: true })
    expect(state.open).toBe(true)
  })
})
