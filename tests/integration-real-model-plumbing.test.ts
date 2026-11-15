// The flow of the opt-in real-model test (tests/real-model-flow.ts) against a SCRIPTED local endpoint (tests/fake-model.ts) instead of a real
// provider, with a real `voxloom up` (same VoxLoom selection as tests/integration-models.test.ts). It checks the test's own plumbing: Add a model
// through the secure-input service, creation, the run driver, finding Changes by run, approve/undo/reject through the app path, and the
// key-leak scan. It says NOTHING about how a real model follows the onboarding note or the tool surface: the fake recognises the test's
// sentences and makes the tool calls a good model would. No key is real; the endpoint is on 127.0.0.1.
import { afterAll, describe, test } from "bun:test"
import { cleanup } from "./helpers.ts"
import { startFakeModel } from "./fake-model.ts"
import { FLOW_OPTIONS, runRealModelFlow } from "./real-model-flow.ts"
import { readConfig } from "./real-model-harness.ts"
import { voxloomProblem, voxloomUnderTest } from "./voxloom-source.ts"

afterAll(cleanup)

const problem = voxloomProblem(FLOW_OPTIONS)
if (problem !== null) console.warn(`[integration-real-model-plumbing] skipped: ${problem}`)
const suite = problem === null ? describe : describe.skip

suite(`Real-model flow plumbing against a scripted local endpoint (${voxloomUnderTest(FLOW_OPTIONS)})`, () => {
  test("the whole flow passes with a fake provider and a fake key", async () => {
    const fake = startFakeModel({ selfName: "Pilot" })
    try {
      await runRealModelFlow(readConfig({ FLYBOTS_REAL_MODEL_BASE_URL: fake.url, FLYBOTS_REAL_MODEL_API_KEY: "sk-fake-plumbing-key-9f8e7d6c5b", FLYBOTS_REAL_MODEL_ID: "fake-1", FLYBOTS_REAL_MODEL_TURN_MS: "60000" }), FLOW_OPTIONS)
    } finally { fake.stop() }
  }, 240_000)
})
