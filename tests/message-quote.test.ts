import { describe, expect, test } from "bun:test"
import { ComposerDrafts } from "../src/renderer/state/composer-drafts.ts"
import { QUOTE_LIMIT, quoteOf, splitQuote, withQuote } from "../src/renderer/state/quote.ts"

describe("replying to a message", () => {
  test("the sent text is the quote above the reply, and reads back into the same two parts", () => {
    const sent = withQuote(quoteOf("小助手", "先检查：\n\n- 版本号"), "我来写")
    expect(sent).toBe("> 小助手：先检查：\n> - 版本号\n\n我来写")
    expect(splitQuote(sent)).toEqual({ quote: "小助手：先检查：\n- 版本号", text: "我来写" })
    expect(withQuote(null, "hello")).toBe("hello")
    expect(splitQuote("a > b\n> c")).toEqual({ quote: null, text: "a > b\n> c" })
  })
  test("a quoted mention does not call that Agent again", () => {
    const sent = withQuote(quoteOf("Ann", "@builder @all go"), "@tester please")
    expect(sent.split("\n")[0]).not.toContain("@")
    expect(sent).toContain("\n\n@tester please")
  })
  test("a long message is cut without splitting a character; an empty one cannot be quoted", () => {
    const quote = quoteOf("a", "😀".repeat(QUOTE_LIMIT + 5))!
    expect(quote.text).toBe(`${"😀".repeat(QUOTE_LIMIT)}…`)
    expect(quoteOf("a", " \n ")).toBeNull()
  })
  test("a quote goes with the message that was accepted, stays after a refused one, and one chosen meanwhile is kept", async () => {
    const draft = new ComposerDrafts().get("agent:a")
    const first = quoteOf("a", "one"), second = quoteOf("a", "two")
    draft.answer(first)
    await draft.submit(async () => false)
    expect(draft.snapshot().quote).toBe(first)
    await draft.submit(async () => { draft.answer(second); return true })
    expect(draft.snapshot().quote).toBe(second)
    await draft.submit(async () => true)
    expect(draft.snapshot().quote).toBeNull()
  })
})
