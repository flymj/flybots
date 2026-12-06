// Plain-words explanations of why a run did not finish, each with what the user can do.
import type { Failure } from "./chat.ts"
import type { EngineKind } from "../../shared/engine-words.ts"
import { MODEL_PENDING_CODE, MODEL_PENDING_FIX, MODEL_PENDING_TEXT } from "./models-loading.ts"

/** The model fix command, in the wording `voxloom up` itself prints. */
export function modelFixCommand(dataDir: string | null): string {
  return `voxloom ${dataDir === null ? "" : `--data-dir "${dataDir}" `}provisions add-provider --provider ID --label TEXT --base-url URL --api-key KEY --models ID,ID`
}

export function describeFailure(failure: Failure, dataDir: string | null, engine: EngineKind = "system"): { title: string; fix?: string } {
  switch (failure.reasonCode) {
    case "run_outcome_unknown":
      return { title: "The outcome of this earlier run is unavailable." }
    case "personal_model_unavailable":
      // A terminal command would run whatever `voxloom` is on PATH; for an engine this app runs, the model is added in the app.
      if (engine !== "system") return { title: "This Agent has no usable model yet.", fix: "Add a model provider under Models (⋯ → Models), then send again." }
      return { title: "This Agent has no usable model yet.", fix: `Add one with:\n${modelFixCommand(dataDir)}\nthen restart VoxLoom (quit and reopen this app).` }
    case "executor_unavailable":
    case "personal_executor_unavailable":
      return { title: "VoxLoom's executor is not connected.", fix: "Wait a moment and send again; if it persists, restart this app." }
    // The executor has not read the new model configuration yet and its running work has not finished: nothing started, nothing is lost.
    case MODEL_PENDING_CODE:
      return { title: MODEL_PENDING_TEXT, fix: MODEL_PENDING_FIX }
    case "model_refusal":
      return {
        title: "The model refused this request (the provider's safety review blocked it).",
        fix: "Rephrase the message or leave out sensitive details and send again. If it keeps happening, choose another model under Models (⋯ → Models).",
      }
    default: break
  }
  const why = failure.reasonCode ?? (failure.code === "partial" ? "only a partial result came back" : failure.code === "stream_lost" ? "the event stream was lost" : failure.code === "not_started" ? "the run did not start" : failure.code)
  return { title: `The run did not finish: ${why}${failure.modelFailureLine === undefined ? "" : ` (${failure.modelFailureLine.slice(0, 200)})`}.` }
}
