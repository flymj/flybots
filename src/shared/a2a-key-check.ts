import { AgentApiError } from "../../vendor/voxloom-agent-client/src/errors.ts"
import type { AgentBackend } from "../../vendor/voxloom-agent-client/src/types.ts"

const context = "flybots-key-check"

/** Only this read-only probe needs positive proof of a successful ListTasks.
 * The SDK decodes RPC errors before checking HTTP status, and treats a result
 * without a tasks array as empty. Do not let either case attest a new key. */
export async function checkA2aProbeResponse(requestBody: unknown, response: Response): Promise<Response> {
  if (typeof requestBody !== "string" || !requestBody.includes(context)) return response
  let rpc: { method?: unknown; params?: { contextId?: unknown }; id?: unknown }
  try { rpc = JSON.parse(requestBody) } catch { return response }
  if (rpc?.method !== "ListTasks" || rpc.params?.contextId !== context) return response
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    // Preserve the HTTP refusal even if its body claims a different RPC error.
    return new Response(null, { status: response.status })
  }
  const text = await response.text()
  let frame: { id?: unknown; error?: unknown; result?: { tasks?: unknown } }
  try { frame = JSON.parse(text) } catch { return new Response(null, { status: 502 }) }
  const tasks = frame?.result?.tasks
  if (frame?.error !== undefined || (frame?.id !== undefined && frame.id !== rpc.id) || !Array.isArray(tasks) ||
      !tasks.every(task => typeof task?.id === "string" && task.id !== "")) return new Response(null, { status: 502 })
  return new Response(text, { status: response.status, headers: { "content-type": "application/json" } })
}

/** The vendored client alone builds the RPC. Its local empty-list projection
 * is the only allowed exception. RPC not_found always carries an RPC suffix. */
export async function checkA2aKey(backend: AgentBackend): Promise<void> {
  try { await backend.conversationRuns(context, { limit: 1 }) } catch (error) {
    if (error instanceof AgentApiError && error.code === "not_found" && error.status === 404 &&
        error.message === "No task of this conversation was found.") return
    throw error
  }
}
