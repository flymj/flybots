import { expect, test } from "bun:test"
import { discoverModelsAt } from "../src/main/local-models.ts"
import { CHANNELS, parsers } from "../src/shared/ipc.ts"

test("local discovery uses fixed model catalogs and returns only usable model identifiers", async () => {
  const stub = async (url: string, init: RequestInit) => {
    expect(url).toBe("http://127.0.0.1:11434/v1/models")
    expect(init.redirect).toBe("error")
    expect(init.headers).toBeUndefined()
    return Response.json({ data: [{ id: "qwen:8b" }, { id: "qwen:8b" }, null, { id: " padded" }, { id: "bad\nmodel" }] })
  }
  expect(await discoverModelsAt("ollama", stub)).toEqual([{ service: "ollama", model: "qwen:8b" }])
})

test("a malformed, oversized, or stopped service leaves manual setup available", async () => {
  for (const reply of [Response.json({ data: {} }), new Response("x".repeat(270_000)), new Response(null, { status: 401 })]) {
    const stub = async () => reply
    expect(await discoverModelsAt("lm-studio", stub)).toEqual([])
  }
  expect(() => parsers[CHANNELS.modelsUseLocal]({ service: "ollama", model: "model", baseUrl: "https://example.test" })).toThrow()
  expect(() => parsers[CHANNELS.modelsUseLocal]({ service: "external", model: "model" })).toThrow()
  expect(parsers[CHANNELS.modelsConnectTOne]({ botId: "voxloom" })).toEqual({ botId: "voxloom" })
  expect(() => parsers[CHANNELS.modelsConnectTOne]({ botId: "voxloom", apiKey: "example" })).toThrow()
})
