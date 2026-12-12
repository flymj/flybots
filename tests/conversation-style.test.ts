import { describe, expect, test } from "bun:test"
import { foldSummary, groupTimeline, type AgentGroup } from "../src/renderer/state/agent-groups.ts"
import type { DisplayBlock } from "../src/renderer/state/answer-stream.ts"
import { CONVERSATION_STYLE_LABEL, CONVERSATION_STYLE_MAX, CONVERSATION_STYLE_NOTE } from "../src/shared/conversation-style.ts"

const note = (key: string, text = key): DisplayBlock => ({ kind: "progress", key, text, streaming: false })
const answer = (key: string, streaming = false): DisplayBlock => ({ kind: "answer", key, text: key, streaming })
const exchange = { kind: "exchange" as const, key: "x" }
const shape = (items: ReadonlyArray<AgentGroup | { kind: string; key: string }>) =>
  items.map((item) => item.kind === "agent"
    ? (item as AgentGroup).items.map((part) => part.kind === "fold" ? `fold(${part.notes.map((n) => n.key).join(",")})` : part.kind === "monologue" ? `monologue(${part.notes.map((n) => n.key).join(",")})` : `${part.kind}:${part.block.key}`)
    : item.key)

describe("one turn reads as one Agent message", () => {
  test("progress notes and the answer share one message; the notes before the answer fold to one line", () => {
    expect(shape(groupTimeline([note("a"), note("b"), answer("final")], false))).toEqual([["fold(a,b)", "answer:final"]])
  })

  test("while the run works, a rolling window of up to 4 thoughts shows in the monologue box and older ones fold", () => {
    expect(shape(groupTimeline([note("a")], true))).toEqual([["monologue(a)"]])
    expect(shape(groupTimeline([note("a"), note("b"), note("c"), note("d")], true))).toEqual([["monologue(a,b,c,d)"]])
    expect(shape(groupTimeline([note("a"), note("b"), note("c"), note("d"), note("e")], true))).toEqual([["fold(a)", "monologue(b,c,d,e)"]])
  })

  test("a run that ended without an answer shows every note: they are the only account of what happened", () => {
    expect(shape(groupTimeline([note("a"), note("b")], false))).toEqual([["note:a", "note:b"]])
  })

  test("a streaming answer stays in the same message as the notes before it", () => {
    expect(shape(groupTimeline([note("a"), answer("p", true)], true))).toEqual([["fold(a)", "answer:p"]])
  })

  test("a message to another Agent stands on its own and splits the groups; only the last group counts as live", () => {
    expect(shape(groupTimeline<DisplayBlock | typeof exchange>([note("a"), note("b"), exchange, note("c"), note("d")], true)))
      .toEqual([["note:a", "note:b"], "x", ["monologue(c,d)"]])
  })

  test("the fold line counts its notes", () => {
    expect(foldSummary(1)).toBe("1 update while working")
    expect(foldSummary(3)).toBe("3 updates while working")
  })
})

describe("the base conversation style", () => {
  test("is Chinese, short, defers to the Agent's instructions and the owner's language, and asks for no step-by-step narration", () => {
    expect(CONVERSATION_STYLE_LABEL).toBe("Flybots 对话方式")
    expect(CONVERSATION_STYLE_NOTE.length).toBeLessThanOrEqual(CONVERSATION_STYLE_MAX)
    expect(CONVERSATION_STYLE_NOTE).toContain("以它们为准")
    expect(CONVERSATION_STYLE_NOTE).toContain("用主人使用的语言回答")
    expect(CONVERSATION_STYLE_NOTE).toContain("不要逐个汇报每次工具调用")
  })
})
