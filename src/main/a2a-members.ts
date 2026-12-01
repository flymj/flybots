import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import { a2aRefusalText } from "../shared/groups.ts"

/** An engine's refusal of an add or create in the app's words when an imported A2A Agent was part of it (`a2a_unsupported`, `a2a_card_missing`, the old-engine answers); anything else is returned as it came. */
export function a2aRefused(error: unknown, involvedA2a: boolean): unknown {
  if (!(error instanceof AgentApiError)) return error
  const text = a2aRefusalText(error.code, error.toolCode, involvedA2a)
  return text === null ? error : new AgentApiError(error.code === "invalid_request" ? "invalid_request" : "not_granted", text, error.status, error.toolCode)
}
