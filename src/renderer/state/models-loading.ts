// What the page says while VoxLoom's executor has not yet read a model change, and when a run was refused for that reason.
// The engine reports it (`GET /models` `executorCurrent`, capability `modelExecutorState`) and announces the flip (`models.changed`, the
// page's `models` hint), so the page reads again on the hint: no timer of its own beyond the settle reads that engines without the stream already get.
import type { ModelListOutcome } from "../../shared/model.ts"

export const MODEL_LOADING_TEXT = "VoxLoom is loading the new model…"
export const MODEL_LOADING_DETAIL = "A model you just added or chose is listed already, but VoxLoom's executor starts using it when it has finished what it is running. A message sent now may wait, or be refused with a request to send again."
/** A run the engine refused with the retryable reason `executor_model_pending`. */
export const MODEL_PENDING_TEXT = "VoxLoom's executor has not read the new model yet: it switches once the work it is running has finished. Nothing was sent and your message is still here."
export const MODEL_PENDING_FIX = "Send the same message again once the status line stops saying VoxLoom is loading the new model. If it keeps saying so, another run is holding the executor: wait for it to finish, or stop it."
export const MODEL_PENDING_CODE = "executor_model_pending"

/** True only when the engine said the executor is behind (`false`); an engine that cannot say, or one that is current, is not loading. */
export const modelsLoading = (outcome: ModelListOutcome | null | undefined): boolean => outcome?.status === "listed" && outcome.executorCurrent === false
