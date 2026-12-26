import { describe, expect, test } from "bun:test"
import { draftOf, inputsLabel, inputsPatch, isChanged, keptCapabilities, modelOf, modelsWithoutProvider, reasoningLabel, reasoningTitle, withCapability } from "../src/renderer/state/model-config.ts"
import { pageOf } from "../src/renderer/state/paging.ts"
import type { ProviderView } from "../src/shared/model.ts"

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
  test("a model named vendor/model belongs to its provider under the id the engine writes", () => {
    const listed = [{ id: "p.vendor-model.1", label: "M", isDefault: false }, { id: "p.kept", label: "K", isDefault: false }]
    const owner = { ...provider, models: ["vendor/model.1"] }
    expect(modelOf(listed, "p", "vendor/model.1")?.label).toBe("M")
    expect(modelsWithoutProvider(listed, [owner]).map((model) => model.id)).toEqual(["p.kept"])
  })
})

describe("the table of models", () => {
  const ids = Array.from({ length: 23 }, (_, index) => `m-${index + 1}`)
  test("a page holds ten; a search counts its own pages, and a page that is gone becomes the last one", () => {
    expect(pageOf(ids, "", 2)).toEqual({ shown: ["m-21", "m-22", "m-23"], page: 2, pages: 3, total: 23 })
    expect(pageOf(ids, " M-2 ", 2)).toEqual({ shown: ["m-2", "m-20", "m-21", "m-22", "m-23"], page: 0, pages: 1, total: 5 })
    expect(pageOf([], "", 0)).toEqual({ shown: [], page: 0, pages: 1, total: 0 })
  })
  test("thinking depth is the range that can be chosen; off is left out where it is not allowed", () => {
    expect(reasoningLabel({ levels: ["none", "low", "high"] })).toBe("关 – 高")
    expect(reasoningLabel({ levels: ["none", "low", "high"], offAllowed: false, default: "low" })).toBe("低 – 高")
    expect(reasoningTitle({ levels: ["none", "low", "high"], offAllowed: false, default: "low" })).toBe("可选：低、高；默认：低")
    expect(reasoningLabel(undefined)).toBe("—")
  })
  test("one multimodal choice sets both overrides, and handing it back clears them", () => {
    expect(inputsPatch("pdf")).toEqual({ imageInput: false, pdfInput: true })
    expect(inputsPatch("image-pdf")).toEqual({ imageInput: true, pdfInput: true })
    expect(inputsLabel({ imageInput: true })).toBe("图片")
    expect(withCapability({ a: { imageInput: true, contextWindow: 1 } }, "a", inputsPatch(""))).toEqual({ a: { contextWindow: 1 } })
  })
})
