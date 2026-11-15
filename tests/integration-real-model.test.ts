// OPT-IN, REAL-MODEL integration test: Add a model, New Agent, the setup (onboarding) interview and management by conversation, with a
// real model in the loop, against a real `voxloom up`. Skipped (and free: no VoxLoom is started) unless ALL of these are set:
//
//   FLYBOTS_REAL_MODEL_BASE_URL   OpenAI-compatible base URL, e.g. https://api.example.com/v1
//   FLYBOTS_REAL_MODEL_API_KEY    the provider's key (handled like the app does: see below)
//   FLYBOTS_REAL_MODEL_ID         the model id to use, e.g. gpt-4o-mini
//
// Optional: FLYBOTS_REAL_MODEL_PROVIDER_ID (default "real-model"), FLYBOTS_REAL_MODEL_LABEL (default "Real model (Flybots test)").
// Budgets (defaults in brackets; the whole run is about 10 minutes): FLYBOTS_REAL_MODEL_READY_MS [60000] model ready after the key,
// FLYBOTS_REAL_MODEL_TURN_MS [90000] one run, FLYBOTS_REAL_MODEL_SETUP_TURNS [12] interview turns, FLYBOTS_REAL_MODEL_STEP_TURNS [4] turns
// per management/search step, FLYBOTS_REAL_MODEL_TOTAL_MS [600000] the test's own timeout.
//
//   FLYBOTS_REAL_MODEL_BASE_URL=... FLYBOTS_REAL_MODEL_API_KEY=... FLYBOTS_REAL_MODEL_ID=... bun test tests/integration-real-model.test.ts
//
// VoxLoom: V4 (add_model_provider, changeFields), like tests/integration-models.test.ts: the committed tree at the vendored commit, or
// ../voxloom's working tree with FLYBOTS_VOXLOOM_WORKING_TREE=1 (tests/voxloom-source.ts).
//
// THE KEY: it goes to VoxLoom only through the secure-input service (`secureSubmit` on the secure surface, which calls
// `decideChange(approve, digest, { apiKey })`), exactly as the secure window does. It is never written to a file by this test, never printed,
// and every failure message is scrubbed of it. At the end the test asserts that the key occurs in no captured stdout/stderr, no log line the
// app's core was given, and no file under the test's temp directory except VoxLoom's own provisions store (see KEY_STORE below).
//
// WHAT IS DETERMINISTIC AND WHAT IS NOT. Marked `[model]` below: the assertion depends on the model's behaviour (it must interview, then call
// update_agent / delete_agent / search+invoke sensibly). Everything unmarked is the app and the server: the Add a model path, creation,
// the Change cards' states, approval/undo/reject through the app path. A `[model]` failure message says what was observed (run status, the
// last event kinds, the Agent's last answer cut to 300 characters) so that a weak model can be told from a broken app.
import { afterAll, describe, test } from "bun:test"
import { cleanup } from "./helpers.ts"
import { missingEnv, readConfig } from "./real-model-harness.ts"
import { FLOW_OPTIONS, runRealModelFlow } from "./real-model-flow.ts"
import { voxloomProblem, voxloomUnderTest } from "./voxloom-source.ts"

afterAll(cleanup)

// Skipped, with its reason in the suite title and on stderr, before anything is started: no VoxLoom, no network, no temp directory.
const missing = missingEnv(process.env)
const problem = missing.length === 0 ? voxloomProblem(FLOW_OPTIONS) : null
const skipReason = missing.length > 0 ? `set ${missing.join(", ")}` : problem
if (skipReason !== null) console.warn(`[integration-real-model] skipped: ${skipReason} (the opt-in real-model test needs FLYBOTS_REAL_MODEL_BASE_URL, FLYBOTS_REAL_MODEL_API_KEY and FLYBOTS_REAL_MODEL_ID)`)
const suite = skipReason === null ? describe : describe.skip
const config = missing.length === 0 ? readConfig(process.env) : null

suite(skipReason === null ? `Real model end to end (${voxloomUnderTest(FLOW_OPTIONS)})` : `Real model end to end (SKIPPED: ${skipReason})`, () => {
  test("Add a model, create an Agent, set it up by interview, manage it by conversation, search and invoke", () => runRealModelFlow(config!), config?.budgets.totalMs ?? 600_000)
})
