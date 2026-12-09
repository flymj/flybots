// The export-side approval notice: an inbound A2A task parked on the engine, shown as a dismissible banner (the decision happens on the engine's Console).
import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { A2aApprovalBanner, upsertA2aApproval, type A2aApprovalItem } from "../src/renderer/components/A2aApprovalBanner.tsx"
import type { AccountHint } from "../src/shared/ipc.ts"

const hint = (taskId: string, count = 1, botId = "voxloom"): Extract<AccountHint, { kind: "a2a_approval" }> =>
  ({ botId, kind: "a2a_approval", ownerAccountId: "acct-1", taskId, count })

describe("upsertA2aApproval", () => {
  test("a new task is appended; the same task of the same bot replaces its count; another bot's task is separate", () => {
    let list: A2aApprovalItem[] = []
    list = upsertA2aApproval(list, hint("t-1"))
    expect(list).toEqual([{ botId: "voxloom", taskId: "t-1", count: 1 }])
    list = upsertA2aApproval(list, hint("t-2", 3))
    expect(list.map((i) => i.taskId)).toEqual(["t-1", "t-2"])
    list = upsertA2aApproval(list, hint("t-1", 2))
    expect(list).toEqual([{ botId: "voxloom", taskId: "t-1", count: 2 }, { botId: "voxloom", taskId: "t-2", count: 3 }])
    list = upsertA2aApproval(list, hint("t-1", 1, "other"))
    expect(list).toHaveLength(3)
  })

  test("the owner id never becomes part of the shown item", () => {
    const list = upsertA2aApproval([], hint("t-1"))
    expect(JSON.stringify(list)).not.toContain("acct-1")
  })
})

describe("A2aApprovalBanner", () => {
  test("nothing pending renders nothing", () => {
    expect(renderToStaticMarkup(<A2aApprovalBanner items={[]} onDismiss={() => {}} />)).toBe("")
  })

  test("each parked task is an alert naming its bot and count, saying the decision is on the engine's Console, with a dismiss button", () => {
    const html = renderToStaticMarkup(<A2aApprovalBanner items={[{ botId: "voxloom", taskId: "t-1", count: 2 }]} botName={() => "本机引擎"} onDismiss={() => {}} />)
    expect(html).toContain("role=\"alert\"")
    expect(html).toContain("本机引擎")
    expect(html).toContain("2")
    expect(html).toContain("Console")
    expect(html).toContain("data-task=\"t-1\"")
    expect(html).toMatch(/<button[^>]*>/u)
    expect(html).not.toContain("acct-1")
  })

  test("without a bot name it falls back to the bot id", () => {
    const html = renderToStaticMarkup(<A2aApprovalBanner items={[{ botId: "voxloom", taskId: "t-1", count: 1 }]} onDismiss={() => {}} />)
    expect(html).toContain("voxloom")
  })
})