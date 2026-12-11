// Models honesty: the engine says whether its executor has read the current model configuration (`GET /models` `executorCurrent`, capability
// `modelExecutorState`); the app says so while it is not true, and says what a refused run means instead of a generic failure.
import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { BackendRegistry } from "../src/main/backends.ts"
import { ModelCatalog } from "../src/main/model-catalog.ts"
import { discoverStoredProvider } from "../src/main/provider-admin.ts"
import { StatusLine } from "../src/renderer/components/StatusLine.tsx"
import { describeFailure } from "../src/renderer/state/failure.ts"
import { contextWindowSourceTitle, formatContextWindow, withManualModel } from "../src/renderer/components/ModelsPage.tsx"
import { MODEL_LOADING_TEXT, MODEL_PENDING_CODE, MODEL_PENDING_FIX, MODEL_PENDING_TEXT, modelsLoading } from "../src/renderer/state/models-loading.ts"
import { readsForHint } from "../src/renderer/state/account-refresh.ts"
import { turnOutcomeText } from "../src/shared/groups.ts"
import { CHANNELS, parsers } from "../src/shared/ipc.ts"
import type { AppStatus } from "../src/shared/model.ts"
import { FakeBackend, FakeBot } from "./fakes.ts"

const rows = [{ modelId: "a/x", label: "X", default: true }, { modelId: "a/y", label: "Y", default: false }]
function catalog(options: { capability: boolean; executorCurrent?: boolean | null; withState?: boolean }) {
  const backend = new FakeBackend()
  backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, models: true, ...(options.capability ? { modelExecutorState: true } : {}) } }
  backend.listModels = async () => { backend.calls.push("listModels"); return rows }
  if (options.withState !== false) backend.modelsState = async () => { backend.calls.push("modelsState"); return { models: rows, executorCurrent: options.executorCurrent ?? null } }
  return { backend, catalog: new ModelCatalog(new BackendRegistry([new FakeBot("voxloom", backend)])) }
}

describe("the model list carries what the engine says about its executor", () => {
  test("with the capability, one read gives the list and executorCurrent (false and true both)", async () => {
    for (const current of [false, true]) {
      const { backend, catalog: c } = catalog({ capability: true, executorCurrent: current })
      const listed = await c.list("voxloom")
      expect(listed).toMatchObject({ status: "listed", executorCurrent: current })
      expect(listed.status === "listed" && listed.models.map((m) => m.id)).toEqual(["a/x", "a/y"])
      expect(backend.calls).toContain("modelsState")
      expect(backend.calls).not.toContain("listModels")
    }
  })
  test("a host that does not supervise the executor (null), an engine without the capability, and an SDK without the call say nothing", async () => {
    for (const options of [{ capability: true, executorCurrent: null }, { capability: false, executorCurrent: false }, { capability: true, executorCurrent: false, withState: false }]) {
      const listed = await catalog(options).catalog.list("voxloom")
      expect(listed.status).toBe("listed")
      expect(listed).not.toHaveProperty("executorCurrent")
    }
  })
})

describe("what the page says", () => {
  const status = { sidecar: { state: "running" }, versions: { app: "1", sdk: "1", apiMajor: 1, apiRevision: 4 }, login: "ok", ready: { model: "ready" } } as unknown as AppStatus
  const line = (modelLoading: boolean) => renderToStaticMarkup(createElement(StatusLine, { status, onRetry: () => undefined, hasConfiguredModels: true, modelLoading }))

  test("only an engine that says false is 'loading'; unknown and current are not", () => {
    expect(modelsLoading({ status: "listed", models: [], executorCurrent: false })).toBe(true)
    expect(modelsLoading({ status: "listed", models: [], executorCurrent: true })).toBe(false)
    expect(modelsLoading({ status: "listed", models: [] })).toBe(false)
    expect(modelsLoading({ status: "unsupported", reason: "x" })).toBe(false)
    expect(modelsLoading(null)).toBe(false)
  })
  test("the status line says VoxLoom is loading the new model until it is true", () => {
    expect(line(true)).toContain(MODEL_LOADING_TEXT)
    expect(line(true)).toContain("VoxLoom is loading the new model…")
    expect(line(false)).not.toContain("loading the new model")
  })
  test("the models hint is what reads again (no timer of the page's own), for the selected bot only", () => {
    expect(readsForHint({ botId: "voxloom", kind: "models" }, "voxloom")).toMatchObject({ models: true })
    expect(readsForHint({ botId: "srv", kind: "models" }, "voxloom")).toMatchObject({ models: false })
  })
  test("a run refused with executor_model_pending says why and what to do, not a generic failure; the group turn says it too", () => {
    // The reason is the point: the executor switches models only after its running work has finished, and nothing was sent.
    expect(MODEL_PENDING_TEXT).toContain("has not read the new model yet")
    expect(MODEL_PENDING_TEXT).toContain("Nothing was sent")
    expect(MODEL_PENDING_FIX).toContain("Send the same message again")
    expect(describeFailure({ code: "failed", reasonCode: MODEL_PENDING_CODE }, null)).toEqual({ title: MODEL_PENDING_TEXT, fix: MODEL_PENDING_FIX })
    expect(describeFailure({ code: "failed", reasonCode: MODEL_PENDING_CODE }, null, "bundled").title).toBe(MODEL_PENDING_TEXT)
    expect(describeFailure({ code: "failed", reasonCode: "something_else" }, null).title).toContain("did not finish")
    expect(turnOutcomeText("Builder", "failed", "executor_model_pending")).toBe("Builder could not start: VoxLoom's executor has not read the new model yet; it switches once its running work has finished. Nothing was sent. Ask again in a moment.")
    expect(turnOutcomeText("Builder", "failed", "executor_run_failed")).toContain("executor stopped the run")
  })
  test("a refused run names the provider's safety review and says what to do", () => {
    const d = describeFailure({ code: "failed", reasonCode: "model_refusal" }, null)
    expect(d.title).toContain("refused")
    expect(d.fix).toContain("Models")
    expect(d.title).not.toContain("did not finish")
  })
  test("a hand-typed model id joins the selection once; blanks and duplicates only clear the box", () => {
    expect(withManualModel(["a/x"], " a/y ")).toEqual({ models: ["a/x", "a/y"], manual: "" })
    expect(withManualModel(["a/x"], "a/x")).toEqual({ models: ["a/x"], manual: "" })
    expect(withManualModel(["a/x"], "   ")).toEqual({ models: ["a/x"], manual: "" })
  })

  test("context window formatting, source tooltips, IPC validation, and provider discovery sanitization", async () => {
    expect(formatContextWindow(128_000)).toBe("128k")
    expect(formatContextWindow(272_000)).toBe("272k")
    expect(formatContextWindow(1_000_000)).toBe("1M")
    expect(formatContextWindow(1_048_576)).toBe("1M")
    expect(contextWindowSourceTitle(272_000, "explicit")).toContain("272,000 tokens (configured override)")
    expect(contextWindowSourceTitle(128_000, "fallback")).toContain("fallback estimate")

    const parsed = parsers[CHANNELS.providersUpdate]({
      botId: "voxloom",
      providerId: "magpie",
      label: "Magpie",
      baseUrl: "https://example.invalid/v1",
      apiFormat: "openai-responses",
      models: ["codex-gpt-6.2-sol"],
      modelCapabilities: { "codex-gpt-6.2-sol": { imageInput: true, contextWindow: 272_000 } },
    })
    expect(parsed.modelCapabilities).toEqual({ "codex-gpt-6.2-sol": { imageInput: true, contextWindow: 272_000 } })
    expect(() => parsers[CHANNELS.providersUpdate]({
      botId: "voxloom",
      providerId: "magpie",
      label: "Magpie",
      baseUrl: "https://example.invalid/v1",
      apiFormat: "openai-responses",
      models: ["codex-gpt-6.2-sol"],
      modelCapabilities: { "codex-gpt-6.2-sol": { contextWindow: 512 } },
    })).toThrow(/contextWindow/)

    const backend = new FakeBackend()
    backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, providers: true } }
    backend.discoverProvider = async () => ({
      status: "listed",
      models: ["m1", "m2"],
      contextWindows: { m1: 256_000, m2: 99 },
    })
    const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
    const discovered = await discoverStoredProvider(registry, "voxloom", "bailian")
    expect(discovered).toEqual({ status: "listed", models: ["m1", "m2"], contextWindows: { m1: 256_000 } })
  })
})
