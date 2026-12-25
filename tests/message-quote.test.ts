import { describe, expect, test } from "bun:test"
import { ComposerDrafts } from "../src/renderer/state/composer-drafts.ts"
import { QUOTE_LIMIT, quoteOf, splitQuote, withQuote } from "../src/renderer/state/quote.ts"
import { draftOf, isChanged, keptCapabilities, modelsWithoutProvider, withCapability } from "../src/renderer/state/model-config.ts"
import type { ProviderView } from "../src/shared/model.ts"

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

describe("editing a provider in place", () => {
  const provider = { providerId: "p", label: "P", baseUrl: "https://p.example/v1", apiFormat: "openai", apiKeyConfigured: true, models: ["a", "b"], modelCapabilities: { a: { contextWindow: 128_000 } } } as unknown as ProviderView
  test("only a real difference counts as unsaved, whatever the order", () => {
    const draft = draftOf(provider)
    expect(isChanged(provider, draft)).toBe(false)
    expect(isChanged(provider, { ...draft, models: ["b", "a"] })).toBe(false)
    expect(isChanged(provider, { ...draft, models: ["a"] })).toBe(true)
    expect(isChanged(provider, { ...draft, capabilities: withCapability(draft.capabilities, "b", { pdfInput: true }) })).toBe(true)
  })
  test("taking an override back removes it, and an unticked model's overrides are not saved", () => {
    const draft = draftOf(provider)
    expect(withCapability(draft.capabilities, "a", { contextWindow: undefined })).toEqual({})
    expect(keptCapabilities({ ...draft, models: ["b"] })).toEqual({})
    expect(provider.modelCapabilities).toEqual({ a: { contextWindow: 128_000 } })
  })
  test("models of a provider are not listed a second time", () => {
    const models = [{ id: "p.a", label: "a" }, { id: "b", label: "b" }, { id: "acp:codex", label: "Codex" }] as never
    expect(modelsWithoutProvider(models, [provider]).map((model) => model.id)).toEqual(["acp:codex"])
  })
})
